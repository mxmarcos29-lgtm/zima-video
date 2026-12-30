package br.zimavideo.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.HttpAuthHandler;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.net.URI;
import java.util.List;

/**
 * Zima Video para Android TV. O app só acha o NAS na rede e abre a página /tv dele em tela cheia: a interface
 * vem do NAS, então as novidades chegam com a atualização do servidor, sem reinstalar o APK.
 */
public class MainActivity extends Activity {
    private static final int BG = 0xFF0F0F10;
    private FrameLayout root;
    private WebView web;
    private SharedPreferences prefs;
    private Finder finder;
    private boolean loaded;     // a página do NAS abriu
    private boolean failed;     // a última tentativa deu erro
    private long backAt;
    private long goneAt;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        prefs = getSharedPreferences("zima", Context.MODE_PRIVATE);
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        setContentView(root);
        immersive();
        String saved = prefs.getString("url", "");
        if (saved.length() > 0) open(saved); else search();
    }

    @Override public void onWindowFocusChanged(boolean has) { super.onWindowFocusChanged(has); if (has) immersive(); }
    private void immersive() {
        root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    // ------------------------------------------------------------ página do NAS
    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void open(final String base) {
        stopFinder();
        dropWeb();
        loaded = false; failed = false;
        root.removeAllViews();
        web = new WebView(this);
        web.setBackgroundColor(BG);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setVerticalScrollBarEnabled(false);
        web.addJavascriptInterface(new Bridge(), "ZimaTV");
        web.setWebViewClient(new Client(base));
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.requestFocus();
        web.loadUrl(base + "/tv");
    }

    private class Client extends WebViewClient {
        private final String base;
        private boolean savedLogin; // usuário e senha guardados já foram tentados
        Client(String base) { this.base = base; }

        // só o NAS abre aqui dentro
        @Override public boolean shouldOverrideUrlLoading(WebView v, String url) { return !url.startsWith(base + "/"); }
        @Override public void onPageFinished(WebView v, String url) {
            if (v != web || failed || !url.startsWith(base)) return;
            loaded = true;
            prefs.edit().putString("url", base).apply();
        }
        @SuppressWarnings("deprecation")
        @Override public void onReceivedError(WebView v, int code, String msg, String url) {
            if (Build.VERSION.SDK_INT < 23 && v == web) offline(base);
        }
        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame() && v == web) offline(base);
        }
        @Override public void onReceivedHttpAuthRequest(WebView v, final HttpAuthHandler h, String host, String realm) {
            String u = prefs.getString("user", ""); String p = prefs.getString("pass", "");
            if (!savedLogin && u.length() > 0) { savedLogin = true; h.proceed(u, p); return; }
            askLogin(h);
        }
        // o Android fechou o processo da página (pouca memória): abre de novo em vez de derrubar o app
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            if (v != web) return true;
            boolean again = System.currentTimeMillis() - goneAt < 20000; // caiu duas vezes seguidas: para e avisa
            goneAt = System.currentTimeMillis();
            if (again) offline(base); else open(base);
            return true;
        }
    }

    private class Bridge {
        @JavascriptInterface public void changeServer() { ui.post(new Runnable() { public void run() { search(); } }); }
        @JavascriptInterface public String version() { return BuildInfo.VERSION; }
    }

    private void dropWeb() {
        if (web == null) return;
        WebView w = web; web = null;
        root.removeView(w); w.stopLoading(); w.destroy();
    }

    private void offline(final String base) {
        failed = true; loaded = false;
        dropWeb();
        LinearLayout box = screen("O NAS não respondeu", "Endereço: " + base.replace("http://", "") + "\nVeja se o NAS está ligado e se a TV está na mesma rede.");
        box.addView(button("Tentar de novo", new Runnable() { public void run() { open(base); } }));
        box.addView(button("Procurar o NAS na rede", new Runnable() { public void run() { search(); } }));
        box.addView(button("Digitar o endereço", new Runnable() { public void run() { manual(); } }));
        box.getChildAt(2).requestFocus();
    }

    // ------------------------------------------------------------ achar o NAS
    private void search() {
        stopFinder();
        dropWeb();
        loaded = false;
        final LinearLayout box = screen("Procurando o Zima Video", "Procurando o NAS na rede desta TV.");
        final TextView info = (TextView) box.getChildAt(1);
        final Button type = button("Digitar o endereço", new Runnable() { public void run() { manual(); } });
        box.addView(type);
        type.requestFocus();
        finder = new Finder(new Finder.Listener() {
            public void found(final String url) {
                ui.post(new Runnable() { public void run() {
                    if (finder == null) return;
                    info.setText("Encontrado:");
                    Button b = button(url.replace("http://", ""), new Runnable() { public void run() { open(url); } });
                    box.addView(b, box.getChildCount() - 1);
                    if (box.getChildCount() == 4) b.requestFocus();
                } });
            }
            public void done(final List<String> urls) {
                ui.post(new Runnable() { public void run() {
                    if (finder == null) return;
                    finder = null;
                    if (urls.size() == 1) { open(urls.get(0)); return; }
                    if (!urls.isEmpty()) return;
                    info.setText("Nenhum NAS com o Zima Video respondeu na porta 8096.\nVeja se a TV está na mesma rede, ou digite o endereço que você usa no computador.");
                    box.addView(button("Procurar de novo", new Runnable() { public void run() { search(); } }));
                } });
            }
        });
        finder.start();
    }
    private void stopFinder() { if (finder != null) { finder.cancel(); finder = null; } }

    private void manual() {
        stopFinder();
        final LinearLayout box = screen("Endereço do NAS", "O mesmo que você usa no computador. Exemplo: 192.168.0.10:8096");
        final EditText in = field(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI, "192.168.0.10:8096");
        in.setText(prefs.getString("url", "").replace("http://", ""));
        final Runnable go = new Runnable() { public void run() {
            String u = normalize(in.getText().toString());
            if (u == null) { Toast.makeText(MainActivity.this, "Endereço inválido", Toast.LENGTH_LONG).show(); return; }
            open(u);
        } };
        in.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            public boolean onEditorAction(TextView v, int id, KeyEvent e) {
                if (id != EditorInfo.IME_ACTION_GO && id != EditorInfo.IME_ACTION_DONE) return false;
                go.run(); return true;
            }
        });
        box.addView(in);
        box.addView(button("Abrir", go));
        box.addView(button("Procurar na rede", new Runnable() { public void run() { search(); } }));
        in.requestFocus();
    }

    /** "192.168.0.10" vira "http://192.168.0.10:8096"; mantém https e outra porta quando a pessoa digita. */
    static String normalize(String t) {
        t = t == null ? "" : t.trim();
        if (t.length() == 0) return null;
        boolean scheme = t.matches("(?i)^https?://.*");
        try {
            URI u = new URI(scheme ? t : "http://" + t);
            if (u.getHost() == null) return null;
            int port = u.getPort();
            if (port < 0 && !"https".equalsIgnoreCase(u.getScheme())) port = scheme ? -1 : Finder.PORT;
            return u.getScheme().toLowerCase() + "://" + u.getHost() + (port > 0 ? ":" + port : "");
        } catch (Exception e) { return null; }
    }

    private void askLogin(final HttpAuthHandler h) {
        final LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(12), dp(24), 0);
        final EditText u = field(InputType.TYPE_CLASS_TEXT, "Usuário");
        final EditText p = field(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD, "Senha");
        u.setText(prefs.getString("user", ""));
        box.addView(u); box.addView(p);
        new AlertDialog.Builder(this).setTitle("Usuário e senha do Zima Video").setView(box).setCancelable(false)
            .setPositiveButton("Entrar", new android.content.DialogInterface.OnClickListener() {
                public void onClick(android.content.DialogInterface d, int w) {
                    String us = u.getText().toString().trim(); String pw = p.getText().toString();
                    prefs.edit().putString("user", us).putString("pass", pw).apply();
                    h.proceed(us, pw);
                }
            })
            .setNegativeButton("Cancelar", new android.content.DialogInterface.OnClickListener() {
                public void onClick(android.content.DialogInterface d, int w) { h.cancel(); search(); }
            }).show();
    }

    // ------------------------------------------------------------ controle remoto
    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        if (web != null && loaded) {
            String k = media(e.getKeyCode());
            if (k != null) {
                if (e.getAction() == KeyEvent.ACTION_DOWN) js("window.zvKey&&zvKey('" + k + "')", null);
                return true;
            }
        }
        return super.dispatchKeyEvent(e);
    }
    private static String media(int c) {
        switch (c) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: return "playpause";
            case KeyEvent.KEYCODE_MEDIA_PLAY: return "play";
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return "pause";
            case KeyEvent.KEYCODE_MEDIA_STOP: return "stop";
            case KeyEvent.KEYCODE_MEDIA_NEXT: return "next";
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: return "prev";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return "ff";
            case KeyEvent.KEYCODE_MEDIA_REWIND: return "rw";
            case KeyEvent.KEYCODE_PROG_RED: return "hide";
            case KeyEvent.KEYCODE_MENU: return "menu";
            default: return null;
        }
    }
    private void js(String code, ValueCallback<String> cb) { if (web != null) web.evaluateJavascript(code, cb); }

    @Override public void onBackPressed() {
        if (web == null || !loaded) { finish(); return; }
        js("window.zvBack?zvBack():0", new ValueCallback<String>() {
            public void onReceiveValue(String v) {
                if ("1".equals(v)) return;
                if (System.currentTimeMillis() - backAt < 2500) { finish(); return; }
                backAt = System.currentTimeMillis();
                Toast.makeText(MainActivity.this, "Aperte Voltar de novo para sair", Toast.LENGTH_SHORT).show();
            }
        });
    }

    @Override protected void onPause() {
        // pausa na hora (e salva o ponto) ao ir para a tela inicial da TV
        if (web != null) { js("window.zvKey&&document.querySelector('#video').pause()", null); web.onPause(); }
        super.onPause();
    }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onDestroy() { stopFinder(); dropWeb(); super.onDestroy(); }

    // ------------------------------------------------------------ telas nativas (antes de o NAS abrir)
    private int dp(int v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }

    private LinearLayout screen(String title, String text) {
        root.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setPadding(dp(48), dp(27), dp(48), dp(27));
        TextView t = new TextView(this);
        t.setText(title); t.setTextSize(32); t.setTextColor(Color.WHITE);
        TextView s = new TextView(this);
        s.setText(text); s.setTextSize(18); s.setTextColor(0xFFA3A3AB); s.setPadding(0, dp(10), 0, dp(20));
        box.addView(t); box.addView(s);
        root.addView(box, new FrameLayout.LayoutParams(-1, -1));
        return box;
    }

    private GradientDrawable shape(int color) { GradientDrawable g = new GradientDrawable(); g.setColor(color); g.setCornerRadius(dp(10)); return g; }

    private Button button(String label, final Runnable fn) {
        final Button b = new Button(this);
        b.setText(label); b.setAllCaps(false); b.setTextSize(18); b.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        b.setPadding(dp(20), dp(8), dp(20), dp(8)); b.setStateListAnimator(null);
        b.setBackground(shape(0xFF1C1C1F)); b.setTextColor(0xFFF1F1F3);
        b.setFocusable(true);
        b.setOnFocusChangeListener(new View.OnFocusChangeListener() {
            public void onFocusChange(View v, boolean on) { b.setBackground(shape(on ? 0xFFF1F1F3 : 0xFF1C1C1F)); b.setTextColor(on ? BG : 0xFFF1F1F3); }
        });
        b.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { fn.run(); } });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(420), ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        b.setLayoutParams(lp);
        return b;
    }

    private EditText field(int type, String hint) {
        EditText e = new EditText(this);
        e.setSingleLine(true); e.setInputType(type); e.setHint(hint); e.setTextSize(20); e.setTextColor(Color.WHITE); e.setHintTextColor(0xFF7D7D86);
        e.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        e.setLayoutParams(new LinearLayout.LayoutParams(dp(420), ViewGroup.LayoutParams.WRAP_CONTENT));
        return e;
    }
}
