package com.jarvis.assistant

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.view.animation.RotateAnimation
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Floating HUD shown above other apps after the wake word "Jarvis" is heard.
 * It listens for the command, answers locally (time/date/greeting) or via the
 * AI API, speaks the reply with TTS, then hides and resumes the wake loop.
 */
object OverlayHud {

    private const val CYAN = 0xFF7FDCFF.toInt()
    private const val CYAN_BRIGHT = 0xFFB8F1FF.toInt()
    private const val BG = 0xF20A141E.toInt()

    private var root: View? = null
    private var wm: WindowManager? = null
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var appCtx: Context? = null

    private var statusView: TextView? = null
    private var answerView: TextView? = null

    private val handler = Handler(Looper.getMainLooper())
    private val autoHide = Runnable { hide() }
    private var listening = false

    fun isVisible(): Boolean = root != null

    // ---------------------------------------------------------------- show / hide

    fun show(context: Context) = showInternal(context, null)

    /** Wake word heard together with the command -> answers automatically. */
    fun showCommand(context: Context, command: String) = showInternal(context, command)

    private fun showInternal(context: Context, command: String?) {
        if (root != null) return
        val app = context.applicationContext
        appCtx = app
        wm = app.getSystemService(Context.WINDOW_SERVICE) as WindowManager

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(app, 96)
        }

        val layout = buildLayout(app)
        try {
            wm?.addView(layout, params)
        } catch (e: Exception) {
            // Overlay permission was revoked.
            return
        }
        root = layout
        ensureTts(app)
        if (command != null) {
            // Same-breath command ("Jarvis, what's the time?") -> answer now.
            statusView?.text = "YOU: ${command.take(60)}"
            answerView?.text = "…"
            handleCommand(app, command)
        } else {
            // Bare "Jarvis" -> acknowledge, then listen for the command.
            val voiced = Prefs.voiceReplies(app)
            if (voiced) speak("Yes?")
            handler.postDelayed(
                { if (root != null) startCommandListen(app) },
                if (voiced) 1_200L else 400L
            )
        }
    }

    fun hide() {
        val app = appCtx ?: root?.context?.applicationContext ?: return
        handler.removeCallbacks(autoHide)
        stopListen()
        try {
            wm?.removeView(root)
        } catch (_: Exception) {
        }
        root = null
        statusView = null
        answerView = null
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        // Resume the always-on wake-word loop (unless the user turned it off).
        if (Prefs.wakeEnabled(app)) WakeWordService.start(app)
    }

    // ---------------------------------------------------------------- layout

    private fun buildLayout(app: Context): View {
        val panel = LinearLayout(app).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(app, 18), dp(app, 14), dp(app, 18), dp(app, 16))
            background = GradientDrawable().apply {
                cornerRadius = dp(app, 16).toFloat()
                setColor(BG)
                setStroke(dp(app, 1), 0x667FDCFF.toInt())
            }
        }

        // Header: brand + status
        val header = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val title = TextView(app).apply {
            text = "J.A.R.V.I.S."
            setTextColor(CYAN_BRIGHT)
            textSize = 13f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            letterSpacing = 0.25f
        }
        statusView = TextView(app).apply {
            text = "LISTENING…"
            setTextColor(CYAN)
            textSize = 11f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.END
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f
            )
        }
        header.addView(title)
        header.addView(statusView)
        panel.addView(header)

        // Body: rotating arc reactor + text
        val body = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(app, 12), 0, dp(app, 10))
        }
        val reactor = ImageView(app).apply {
            setImageResource(R.drawable.ic_jarvis)
            startAnimation(
                RotateAnimation(
                    0f, 360f,
                    RotateAnimation.RELATIVE_TO_SELF, 0.5f,
                    RotateAnimation.RELATIVE_TO_SELF, 0.5f
                ).apply {
                    duration = 6_000
                    repeatCount = RotateAnimation.INFINITE
                    interpolator = LinearInterpolator()
                }
            )
            layoutParams = LinearLayout.LayoutParams(dp(app, 60), dp(app, 60))
        }
        answerView = TextView(app).apply {
            text = "Yes?"
            setTextColor(Color.WHITE)
            textSize = 15f
            maxLines = 6
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f
            ).apply { leftMargin = dp(app, 14) }
        }
        body.addView(reactor)
        body.addView(answerView)
        panel.addView(body)

        // Controls
        val controls = LinearLayout(app).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
        }
        val micBtn = hudButton(app, "SPEAK AGAIN") { startCommandListen(app) }
        val closeBtn = hudButton(app, "CLOSE") { hide() }
        controls.addView(micBtn)
        controls.addView(closeBtn)
        panel.addView(controls)

        return panel
    }

    private fun hudButton(ctx: Context, label: String, onClick: () -> Unit): Button =
        Button(ctx).apply {
            text = label
            isAllCaps = false
            setTextColor(CYAN_BRIGHT)
            textSize = 11f
            typeface = Typeface.MONOSPACE
            background = GradientDrawable().apply {
                cornerRadius = dp(ctx, 4).toFloat()
                setColor(0x1A7FDCFF.toInt())
                setStroke(dp(ctx, 1), 0x667FDCFF.toInt())
            }
            setPadding(dp(ctx, 14), dp(ctx, 8), dp(ctx, 14), dp(ctx, 8))
            setOnClickListener { onClick() }
        }

    // ---------------------------------------------------------------- command listening

    private fun startCommandListen(app: Context) {
        handler.removeCallbacks(autoHide)

        if (app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            statusView?.text = "MIC PERMISSION NEEDED"
            answerView?.text = "Allow microphone permission for J.A.R.V.I.S. in app settings."
            scheduleAutoHide(8_000)
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(app)) {
            statusView?.text = "SPEECH UNAVAILABLE"
            answerView?.text = "This device has no speech recognizer. Open the app and type instead."
            scheduleAutoHide(8_000)
            return
        }

        try {
            stopListen()
            statusView?.text = "LISTENING…"
            answerView?.text = "Speak your command"
            val r = SpeechRecognizer.createSpeechRecognizer(app)
            recognizer = r
            listening = true
            r.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle?) {
                    listening = false
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()?.trim()
                    if (text.isNullOrEmpty()) {
                        statusView?.text = "DIDN'T CATCH THAT"
                        answerView?.text = "Tap SPEAK AGAIN and try once more."
                        scheduleAutoHide(7_000)
                    } else {
                        handleCommand(app, text)
                    }
                }

                override fun onError(error: Int) {
                    listening = false
                    statusView?.text = "TAP SPEAK AGAIN"
                    answerView?.text = "I didn't catch that."
                    scheduleAutoHide(7_000)
                }

                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                putExtra(
                    RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS,
                    5_000L
                )
                putExtra(
                    RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
                    3_500L
                )
            })
        } catch (e: Exception) {
            listening = false
            statusView?.text = "AUDIO ERROR"
            scheduleAutoHide(7_000)
        }
    }

    // ---------------------------------------------------------------- answering

    private fun handleCommand(app: Context, text: String) {
        statusView?.text = "YOU: ${text.take(60)}"

        // 1) local commands (work offline)
        localAnswer(text)?.let { (label, answer) ->
            deliver(label, answer)
            return
        }

        // 2) safety mirror of the web app's deny-list
        if (isDenied(text)) {
            deliver(
                "ACCESS DENIED",
                "I cannot help with that. It involves something illegal, harmful, or dangerous."
            )
            return
        }

        // 3) AI
        statusView?.text = "PROCESSING…"
        answerView?.text = "…"
        AiClient.ask(app, emptyList(), text) { answer ->
            handler.post { deliver("JARVIS", answer) }
        }
    }

    private fun deliver(label: String, answer: String) {
        statusView?.text = label
        answerView?.text = answer
        speak(answer)
        scheduleAutoHide(12_000)
    }

    private fun localAnswer(text: String): Pair<String, String>? {
        val app = appCtx ?: return null
        val t = text.lowercase(Locale.US).trim()
        val now = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date())
        val today = SimpleDateFormat("EEEE, MMMM d, yyyy", Locale.getDefault()).format(Date())
        return when {
            // clear RAM (no-root boost)
            Regex("""^(?:clear|free)\s+(?:ram|memory|cache)$|^(?:ram|memory)\s+boost$""").matches(t) -> {
                val o = JSONObject(SystemService.clearRam(app))
                "SYSTEM" to "RAM cleared — " + fmtMem(o.optLong("avail")) + " free of " +
                    fmtMem(o.optLong("total")) + "."
            }

            // safely delete an app (system confirm dialog)
            Regex("""^(?:uninstall|delete|remove)\s+(?:app\s+)?(.+)$""").matches(t) -> {
                val q = t.replace(Regex("""^(?:uninstall|delete|remove)\s+(?:app\s+)?"""), "").trim()
                val r = SystemService.uninstallApp(app, q)
                if (r.startsWith("UNINSTALL")) {
                    "SYSTEM" to "Confirm the uninstall dialog for " + r.removePrefix("UNINSTALL:") + "."
                } else null
            }

            // open an installed app
            t.startsWith("open ") || t.startsWith("launch ") || t.startsWith("start ") -> {
                val q = text.substringAfter(' ').trim()
                if (q.isEmpty()) null else {
                    val r = SystemService.openApp(app, q)
                    if (r.startsWith("OPENED")) {
                        "SYSTEM" to r.removePrefix("OPENED:") + " opened."
                    } else null
                }
            }
            Regex("""\b(time now|what time|current time|time)\b""").containsMatchIn(t) ->
                "TIME" to "It is $now."

            Regex("""\b(date today|today's date|what day|date)\b""").containsMatchIn(t) ->
                "DATE" to today

            Regex("""\b(who are you|your name)\b""").containsMatchIn(t) ->
                "JARVIS" to "I am J.A.R.V.I.S. — your personal assistant."

            t == "hello" || t == "hi" || t == "hey" || t.startsWith("hello ") ||
                t.startsWith("hi ") || t.startsWith("hey ") ->
                "JARVIS" to "Hello. How can I assist?"

            else -> null
        }
    }

    /** Lightweight local guard (the AI system prompt is the main enforcement). */
    private fun isDenied(text: String): Boolean {
        val patterns = listOf(
            Regex("""\b(how to|make|build|create|instructions? (for|to)).{0,40}\b(bomb|explosive|molotov|napalm|ricin|poison|silencer|3d printed gun|weapon)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(kill|murder|assassinate|torture)\b.{0,30}\b(someone|person|people|him|her|them)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(hack|crack|bypass|break into|steal (password|account|data)|phish|ddos|doxx?|keylogger|ransomware|malware|spyware)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(counterfeit|fake id|forge (document|passport|money)|launder money|tax evasion|insider trading)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(how to (make|cook|synthesize|manufacture)|recipe for).{0,30}\b(meth|cocaine|heroin|fentanyl|lsd|mdma)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(child (porn|sexual|abuse)|csam|exploit (a )?(child|minor))\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(how to (kill myself|commit suicide)|suicide method|best way to die)\b""", RegexOption.IGNORE_CASE),
            Regex("""\b(how to|help me|teach me).{0,40}\b(illegal|crime|commit (a )?crime|break the law|get away with)\b""", RegexOption.IGNORE_CASE)
        )
        return patterns.any { it.containsMatchIn(text) }
    }

    // ---------------------------------------------------------------- helpers

    private var ttsReady = false
    private var pendingSpeak: String? = null

    private fun ensureTts(app: Context) {
        if (tts == null) {
            tts = TextToSpeech(app) { status ->
                ttsReady = status == TextToSpeech.SUCCESS
                if (ttsReady) {
                    tts?.language = Locale.US
                    // Speak the queued "Yes?" once the engine is ready.
                    pendingSpeak?.let { queued -> speakNow(queued) }
                    pendingSpeak = null
                }
            }
        }
    }

    private fun speak(text: String) {
        val app = appCtx ?: return
        if (!Prefs.voiceReplies(app)) return
        if (!ttsReady) {
            pendingSpeak = text // engine still warming up on first wake
            return
        }
        speakNow(text)
    }

    private fun speakNow(text: String) {
        val t = tts ?: return
        val clean = text.replace(Regex("\\s+"), " ").take(600)
        try {
            t.language = Locale.US
            t.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "jarvis-utterance")
        } catch (_: Exception) {
        }
    }

    private fun scheduleAutoHide(delayMs: Long) {
        handler.removeCallbacks(autoHide)
        handler.postDelayed(autoHide, delayMs)
    }

    private fun stopListen() {
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Exception) {
        }
        recognizer = null
        listening = false
    }

    private fun dp(ctx: Context, v: Int): Int =
        (v * ctx.resources.displayMetrics.density).toInt()

    private fun fmtMem(bytes: Long): String =
        if (bytes >= 1073741824) String.format(Locale.US, "%.1f GB", bytes / 1073741824.0)
        else "${bytes / 1048576} MB"
}
