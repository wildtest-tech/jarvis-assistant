package com.jarvis.assistant

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import java.util.Locale

/**
 * Hosts the J.A.R.V.I.S. web HUD (assets/www) and bridges it to native features:
 *  - native speech-to-text (web speech is unreliable inside WebView)
 *  - saving the AI API key so the overlay HUD can use it too
 *  - opening links in the real browser
 *  - starting the always-on wake-word service
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private val reqMic = 4101
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CrashLog.install(this)

        webView = WebView(this)
        setContentView(webView)

        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true          // localStorage for chat history
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.allowFileAccess = true

        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val wanted = arrayOf(
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE,
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    ).filter { request.resources.contains(it) }.toTypedArray()
                    if (wanted.isNotEmpty()) request.grant(wanted) else request.deny()
                }
            }
        }

        // Native TTS: the WebView has no speechSynthesis, so replies are
        // spoken through Android's TextToSpeech engine via the bridge.
        tts = TextToSpeech(this) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            if (ttsReady) tts?.language = Locale.US
        }

        webView.addJavascriptInterface(JarvisBridge(), "JarvisBridge")
        webView.loadUrl("file:///android_asset/www/index.html")

        askMicPermission()
    }

    // ---------------------------------------------------------------- permissions

    private fun askMicPermission() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), reqMic)
        } else {
            enableWakeWord()
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == reqMic) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                enableWakeWord()
            } else {
                Toast.makeText(
                    this,
                    "Microphone permission is required for the wake word.",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    /**
     * Wake word + floating HUD both need: microphone permission (above) and
     * "Display over other apps" (SYSTEM_ALERT_WINDOW).
     */
    private fun enableWakeWord() {
        if (!Prefs.wakeEnabled(this)) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
            Toast.makeText(
                this,
                "Allow \"Display over other apps\" so Jarvis can answer above other apps.",
                Toast.LENGTH_LONG
            ).show()
            startActivity(
                Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
            )
            return
        }
        WakeWordService.start(this)
    }

    override fun onResume() {
        super.onResume()
        // The in-app mic owns the speech recognizer while the app is open —
        // running the wake loop at the same time caused mic spam and freezes.
        WakeWordService.pause()
        if (OverlayHud.isVisible()) OverlayHud.hide()
    }

    override fun onStop() {
        super.onStop()
        // App fully hidden -> wake word "Jarvis" works again (if enabled).
        // If disabled: stop the service completely so the mic is OFF when closed.
        if (Prefs.wakeEnabled(this)) WakeWordService.resume()
        else WakeWordService.stop(this)
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    /** Called by the bridge when TTS finishes (or fails) so the HUD status resets. */
    private fun notifySpeakEnd() {
        runOnUiThread {
            try {
                webView.evaluateJavascript(
                    "window.__jarvisOnSpeakEnd && window.__jarvisOnSpeakEnd();",
                    null
                )
            } catch (_: Exception) {
            }
        }
    }

    // ---------------------------------------------------------------- JS bridge

    inner class JarvisBridge {

        /** Web Settings -> shared prefs, so the floating overlay can use the same AI key. */
        @JavascriptInterface
        fun saveAiConfig(json: String): String = Prefs.saveAiConfig(this@MainActivity, json)

        /** Native speech-to-text; result is pushed back into the page. */
        @JavascriptInterface
        fun startSpeech() {
            runOnUiThread {
                NativeSpeech.start(this@MainActivity) { text ->
                    val esc = text
                        .replace("\\", "\\\\")
                        .replace("'", "\\'")
                        .replace("\r", " ")
                        .replace("\n", " ")
                    webView.evaluateJavascript(
                        "window.__jarvisOnSpeech && window.__jarvisOnSpeech('$esc');",
                        null
                    )
                }
            }
        }

        /** Open links in the real browser instead of inside the WebView. */
        @JavascriptInterface
        fun openLink(url: String) {
            runOnUiThread {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, "No app can open: $url", Toast.LENGTH_SHORT)
                        .show()
                }
            }
        }

        @JavascriptInterface
        fun startWake() {
            runOnUiThread { enableWakeWord() }
        }

        @JavascriptInterface
        fun stopWake() {
            WakeWordService.stop(this@MainActivity)
        }

        /** Web Settings toggle: turn the always-on wake word (and its mic) on/off. */
        @JavascriptInterface
        fun saveWake(enabled: Boolean) {
            Prefs.setWakeEnabled(this@MainActivity, enabled)
            runOnUiThread {
                if (enabled) enableWakeWord()
                else WakeWordService.stop(this@MainActivity)
            }
        }

        // ---------------- voice output (native TTS) ----------------

        private var lastSpeakText = ""
        private var lastSpeakAt = 0L

        /** Speaks Jarvis's reply aloud using the Android TTS engine. */
        @JavascriptInterface
        fun speak(text: String) {
            runOnUiThread {
                val now = System.currentTimeMillis()
                if (text == lastSpeakText && now - lastSpeakAt < 1_500) {
                    notifySpeakEnd()
                    return@runOnUiThread
                }
                lastSpeakText = text
                lastSpeakAt = now
                val engine = tts
                if (!ttsReady || engine == null) {
                    notifySpeakEnd()
                    return@runOnUiThread
                }
                engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {}
                    override fun onDone(utteranceId: String?) = notifySpeakEnd()

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) = notifySpeakEnd()
                    override fun onError(utteranceId: String?, errorCode: Int) = notifySpeakEnd()
                })
                engine.speak(
                    text,
                    TextToSpeech.QUEUE_FLUSH,
                    null,
                    "jarvis-" + System.currentTimeMillis()
                )
            }
        }

        @JavascriptInterface
        fun stopSpeak() {
            runOnUiThread {
                try {
                    tts?.stop()
                } catch (_: Exception) {
                }
                notifySpeakEnd()
            }
        }

        // ---------------- system control ----------------

        @JavascriptInterface
        fun listApps(): String = SystemService.listApps(this@MainActivity)

        @JavascriptInterface
        fun openApp(query: String): String = SystemService.openApp(this@MainActivity, query)

        @JavascriptInterface
        fun closeApp(query: String): String = SystemService.closeApp(this@MainActivity, query)

        @JavascriptInterface
        fun clearRam(): String = SystemService.clearRam(this@MainActivity)

        @JavascriptInterface
        fun ramInfo(): String = SystemService.ramInfo(this@MainActivity)

        /** Always safe: opens the system uninstall dialog for user confirmation. */
        @JavascriptInterface
        fun uninstallApp(query: String): String =
            SystemService.uninstallApp(this@MainActivity, query)

        /** Saves a base64 file (built project) into Downloads. */
        @JavascriptInterface
        fun saveFile(name: String, base64: String): String =
            SystemService.saveDownload(this@MainActivity, name, base64)

        @JavascriptInterface
        fun overlayPermission(): Boolean =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this@MainActivity)
    }
}
