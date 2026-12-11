package com.mmmunch.kitchen;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

/**
 * The kitchen screen (admin.mmmunch.com/kitchen) as an app, with the admin a tap away as on the web
 * (the kitchen's Admin button and the admin's Kitchen button): full screen, the tablet stays awake,
 * the new-order ring needs no tap first, and it comes back by itself after the internet drops.
 */
public class MainActivity extends Activity {
    private static final String HOST = "admin.mmmunch.com";
    private static final String HOME = "https://" + HOST + "/kitchen";
    // The page reads this in its user agent to know it runs inside the app.
    private static final String AGENT = " MmmunchKitchen/1";
    private static final long RETRY_MS = 10000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable retry = this::reload;
    private FrameLayout root;
    private WebView web;
    private PrinterBridge printer;
    private View offline;
    private boolean failed;
    private ConnectivityManager.NetworkCallback networkCallback;
    private OnBackInvokedCallback backCallback;
    private boolean backRegistered;
    // A camera request from the page, waiting while Android asks the kitchen to allow the camera.
    private PermissionRequest cameraAsk;
    private static final int CAMERA_CODE = 7;
    // A photo the admin asked to upload, waiting while the tablet's file picker is open.
    private ValueCallback<Uri[]> filesAsk;
    private static final int FILES_CODE = 8;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        // Android draws apps under the status and navigation bars; keep the page clear of them and of the keyboard.
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
            } else {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        offline = offlineView();
        root.addView(offline, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        addWeb();
        if (saved == null || web.restoreState(saved) == null) web.loadUrl(HOME);

        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                handler.post(() -> { if (failed) reload(); });
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networkCallback);
    }

    private void addWeb() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // the sign-in is kept here, so staff stay signed in
        s.setMediaPlaybackRequiresUserGesture(false); // the new-order ring may sound without a tap
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + AGENT);
        // Order tickets for the receipt printer: the page can't reach a printer itself.
        printer = new PrinterBridge(this, web, HOST);
        web.addJavascriptInterface(printer, PrinterBridge.NAME);
        CookieManager.getInstance().setAcceptCookie(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && HOST.equals(uri.getHost())) return false;
                // Anything that isn't ours opens in the tablet's browser, not in the kitchen screen.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                printer.pageHost = hostOf(url);
                failed = false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!failed) {
                    handler.removeCallbacks(retry);
                    offline.setVisibility(View.GONE);
                    web.setVisibility(View.VISIBLE);
                }
                syncBack();
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                printer.pageHost = hostOf(url);
                syncBack();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // The page's process died (Android short of memory, or a crash): start the page afresh.
                root.removeView(web);
                web.destroy();
                addWeb();
                web.loadUrl(HOME);
                return true;
            }
        });

        // The page's own "are you sure?" questions, without the web address as a title.
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }

            // The Scan button. Only our own page gets the camera, and only the camera.
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                boolean ours = HOST.equals(hostOf(request.getOrigin().toString()));
                boolean video = false;
                for (String r : request.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) video = true;
                if (!ours || !video) { request.deny(); return; }
                if (checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
                    return;
                }
                if (cameraAsk != null) cameraAsk.deny();
                cameraAsk = request;
                requestPermissions(new String[] { android.Manifest.permission.CAMERA }, CAMERA_CODE);
            }

            // Admin's "Upload photo" buttons: the tablet's own picker for photos and files.
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filesAsk != null) filesAsk.onReceiveValue(null);
                filesAsk = callback;
                try {
                    startActivityForResult(params.createIntent(), FILES_CODE);
                } catch (ActivityNotFoundException e) {
                    filesAsk = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (request == cameraAsk) cameraAsk = null;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message)
                        .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                        .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }
        });

        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code != CAMERA_CODE || cameraAsk == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            cameraAsk.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE });
        } else {
            cameraAsk.deny();
        }
        cameraAsk = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != FILES_CODE || filesAsk == null) return;
        filesAsk.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        filesAsk = null;
    }

    // Only our own page over https may use the printer.
    private static String hostOf(String url) {
        Uri u = url == null ? null : Uri.parse(url);
        return u != null && "https".equals(u.getScheme()) ? u.getHost() : null;
    }

    private void showOffline() {
        failed = true;
        web.setVisibility(View.INVISIBLE);
        offline.setVisibility(View.VISIBLE);
        handler.removeCallbacks(retry);
        handler.postDelayed(retry, RETRY_MS);
    }

    private void reload() {
        handler.removeCallbacks(retry);
        String url = web.getUrl();
        if (url == null || !url.startsWith("https://" + HOST)) web.loadUrl(HOME);
        else web.reload();
    }

    private View offlineView() {
        int pad = dp(32);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(pad, pad, pad, pad);
        box.setBackgroundColor(Color.BLACK);
        box.setVisibility(View.GONE);

        TextView title = new TextView(this);
        title.setText(R.string.offline_title);
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView text = new TextView(this);
        text.setText(R.string.offline_text);
        text.setTextColor(0xFFCCCCCC);
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        text.setGravity(Gravity.CENTER);
        text.setMaxWidth(dp(520));
        text.setPadding(0, dp(12), 0, dp(24));
        box.addView(text);

        Button again = new Button(this);
        again.setText(R.string.offline_retry);
        again.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        again.setOnClickListener(v -> reload());
        box.addView(again, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    // Back steps back through the pages (from Admin to the kitchen screen); on the first page it leaves the app as usual.
    private void syncBack() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (backCallback == null) backCallback = () -> { if (web.canGoBack()) web.goBack(); };
        boolean want = web.canGoBack();
        if (want == backRegistered) return;
        OnBackInvokedDispatcher d = getOnBackInvokedDispatcher();
        if (want) d.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCallback);
        else d.unregisterOnBackInvokedCallback(backCallback);
        backRegistered = want;
    }

    // Before Android 13; newer versions use the callback above.
    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (failed) reload();
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(retry);
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback);
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
