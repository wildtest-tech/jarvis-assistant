package com.jarvis.assistant

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * Always-on foreground service that keeps a low-power speech loop running and
 * watches for the wake word "Jarvis" (even when the app is in the background).
 * When the wake word is heard it opens the floating overlay HUD.
 */
class WakeWordService : Service() {

    companion object {
        private const val CHANNEL_ID = "jarvis_wake"
        private const val NOTIF_ID = 42

        @Volatile
        private var instance: WakeWordService? = null

        @Volatile
        private var pauseRequested = false

        /**
         * Stops the wake loop while the app is open, so the in-app mic owns the
         * speech recognizer. Two recognizers at once caused mic spam and freezes.
         */
        fun pause() {
            pauseRequested = true
            val s = instance ?: return
            s.handler.post {
                s.handler.removeCallbacks(s.restartRunnable)
                s.handler.removeCallbacks(s.resumeRunnable)
                s.destroyRecognizer()
            }
        }

        fun start(c: Context) {
            val intent = Intent(c, WakeWordService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    c.startForegroundService(intent)
                } else {
                    c.startService(intent)
                }
            } catch (e: Exception) {
                // Android 12+ throws ForegroundServiceStartNotAllowedException when the
                // floating HUD hides while the app is in the background. The service is
                // already running in that case, so just resume the listening loop.
                resume()
            }
        }

        /**
         * Resumes the wake loop without starting a new service (safe from background).
         * Starts after a short grace period so the mic is fully released by the
         * just-closed activity - starting too fast caused recognizer-busy errors
         * and a burst of mic-indicator flicker when closing the app.
         */
        fun resume() {
            pauseRequested = false
            val s = instance ?: return
            s.handler.removeCallbacks(s.resumeRunnable)
            s.handler.postDelayed(s.resumeRunnable, 1_500)
        }

        fun stop(c: Context) {
            c.stopService(Intent(c, WakeWordService::class.java))
        }
    }

    private var recognizer: SpeechRecognizer? = null
    private var listening = false
    @Volatile
    private var destroyed = false
    private var failStreak = 0
    private var sessionStartedAt = 0L
    private var lastCallbackAt = 0L
    private var pendingWake: String? = null
    private val handler = Handler(Looper.getMainLooper())
    /** The activation phrase - "Jarvis", "hello jarvis", or whatever the user set. */
    private val wakeRegex: Regex
        get() = Regex(
            "\\b" + Regex.escape(Prefs.wakePhrase(this)) + "\\b",
            RegexOption.IGNORE_CASE
        )

    private val restartRunnable = Runnable {
        if (!pauseRequested && !listening && !OverlayHud.isVisible()) listenOnce()
    }

    private val resumeRunnable = Runnable {
        if (!pauseRequested && !destroyed && !listening && !OverlayHud.isVisible()) listenOnce()
    }

    /**
     * Safety net: some OEM recognizers go completely silent instead of calling
     * back with an error. Without this the loop would die (mic stuck on or off).
     */
    private val watchdog = Runnable {
        if (destroyed || pauseRequested) return@Runnable
        if (listening && System.currentTimeMillis() - lastCallbackAt > 40_000) {
            destroyRecognizer()
            scheduleRestart(500)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        destroyed = false
        createChannel()
        startAsForeground()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Resumes listening after the overlay hides (start() is called again then),
        // but never while the app itself is open (pauseRequested). The short delay
        // lets the previous recognizer fully release the mic first.
        if (!pauseRequested && !listening && !OverlayHud.isVisible()) {
            handler.removeCallbacks(resumeRunnable)
            handler.postDelayed(resumeRunnable, 800)
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        destroyed = true
        instance = null
        pendingWake = null
        handler.removeCallbacksAndMessages(null)
        destroyRecognizer()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        super.onDestroy()
    }

    // ---------------------------------------------------------------- listening loop

    /**
     * Reuses ONE recognizer across sessions. The previous version destroyed and
     * rebuilt the recognizer on every cycle: destroy() releases the mic (privacy
     * indicator OFF) and create+startListening re-acquires it (ON) - repeated
     * every few seconds, that was the mic on/off spam when leaving the app.
     */
    private fun ensureRecognizer(): SpeechRecognizer {
        recognizer?.let { return it }
        val r = SpeechRecognizer.createSpeechRecognizer(this)
        r.setRecognitionListener(listener)
        recognizer = r
        return r
    }

    private fun listenOnce() {
        if (destroyed || listening || pauseRequested) return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            stopSelf()
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) return

        try {
            val r = ensureRecognizer()
            listening = true
            sessionStartedAt = System.currentTimeMillis()
            lastCallbackAt = sessionStartedAt
            r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                // Long windows: one session now stays open for many seconds of
                // silence, so the mic indicator sits STEADY instead of pulsing
                // on/off with every short session.
                putExtra(
                    RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS,
                    5_000L
                )
                putExtra(
                    RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS,
                    10_000L
                )
                putExtra(
                    RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
                    7_500L
                )
            })
            handler.removeCallbacks(watchdog)
            handler.postDelayed(watchdog, 45_000)
        } catch (e: Exception) {
            listening = false
            // Broken instance - drop it so the next attempt builds a fresh one.
            try {
                recognizer?.destroy()
            } catch (_: Exception) {
            }
            recognizer = null
            scheduleRestart(1_500)
        }
    }

    /** Fallback if the recognizer never delivers a final result after the wake word. */
    private val finalizeWake = Runnable {
        val heard = pendingWake
        pendingWake = null
        openHud(heard ?: "")
    }

    private fun textOf(bundle: Bundle?): String? =
        bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()

    /**
     * Strips the wake word and leading filler: "Hey Jarvis, open youtube"
     * -> "open youtube".
     */
    private fun stripWake(raw: String): String {
        var s = raw.replace(wakeRegex, " ")
        s = s.replace(
            Regex("""^(?:\s*\b(?:hey|hi|hello|ok|okay|yo|please|jarvis)\b[,.!? ]*)+""", RegexOption.IGNORE_CASE),
            " "
        )
        return s.replace(Regex("""[,.!?]+$"""), "").trim()
    }

    /** Opens the HUD; if the user said the command in the same breath, runs it automatically. */
    private fun openHud(raw: String) {
        listening = false
        pendingWake = null
        handler.removeCallbacks(finalizeWake)
        handler.removeCallbacks(restartRunnable)
        handler.post {
            destroyRecognizer()
            val command = stripWake(raw)
            if (command.isEmpty()) OverlayHud.show(this@WakeWordService)
            else OverlayHud.showCommand(this@WakeWordService, command)
        }
    }

    private val listener = object : RecognitionListener {
        override fun onPartialResults(partialResults: Bundle?) {
            lastCallbackAt = System.currentTimeMillis()
            val t = textOf(partialResults) ?: return
            failStreak = 0
            // Keep listening after the wake word so the rest of the sentence
            // ("Jarvis, what's the time?") is captured for automatic answering.
            if (pendingWake != null || wakeRegex.containsMatchIn(t)) {
                pendingWake = t
                handler.removeCallbacks(finalizeWake)
                handler.postDelayed(finalizeWake, 3_500)
            }
        }

        override fun onResults(results: Bundle?) {
            handler.removeCallbacks(finalizeWake)
            lastCallbackAt = System.currentTimeMillis()
            val final = textOf(results)
            val pending = pendingWake
            if (pending != null || (final != null && wakeRegex.containsMatchIn(final))) {
                openHud(if (!final.isNullOrBlank()) final else pending ?: "")
            } else {
                // Normal session end with no wake word: KEEP THE LOOP ALIVE and
                // resume almost instantly (same recognizer, ~150ms gap) so the
                // mic indicator stays visually steady.
                pendingWake = null
                listening = false
                failStreak = 0
                scheduleRestart(150)
            }
        }

        override fun onError(error: Int) {
            listening = false
            lastCallbackAt = System.currentTimeMillis()
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                stopSelf()
                return
            }
            // We already heard the wake word - answer with it even if the
            // recognizer errors out mid-sentence.
            if (pendingWake != null) {
                handler.removeCallbacks(finalizeWake)
                finalizeWake.run()
                return
            }
            when (error) {
                // Nobody spoke / nothing matched - a NORMAL end of session, not a
                // failure. Restart right away so the mic barely dips.
                SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                SpeechRecognizer.ERROR_NO_MATCH -> scheduleRestart(200)

                // Contested or broken recognizer state: destroy it so the next
                // attempt starts from a clean instance (with a cooling-off gap).
                SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> {
                    try {
                        recognizer?.destroy()
                    } catch (_: Exception) {
                    }
                    recognizer = null
                    scheduleRestart(2_500)
                }

                SpeechRecognizer.ERROR_CLIENT -> {
                    try {
                        recognizer?.destroy()
                    } catch (_: Exception) {
                    }
                    recognizer = null
                    scheduleRestart(700)
                }

                else -> {
                    // Exponential backoff for repeated unknown failures.
                    val quickFail = System.currentTimeMillis() - sessionStartedAt < 3_000
                    failStreak = if (quickFail) failStreak + 1 else 0
                    scheduleRestart(
                        (700L * (1 shl failStreak.coerceAtMost(3))).coerceAtLeast(700L)
                    )
                }
            }
        }

        override fun onEndOfSpeech() {
            lastCallbackAt = System.currentTimeMillis()
        }
        override fun onReadyForSpeech(params: Bundle?) {
            sessionStartedAt = System.currentTimeMillis()
            lastCallbackAt = sessionStartedAt
        }
        override fun onBeginningOfSpeech() {
            lastCallbackAt = System.currentTimeMillis()
        }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun scheduleRestart(delayMs: Long) {
        handler.removeCallbacks(restartRunnable)
        handler.postDelayed(restartRunnable, delayMs)
    }

    private fun destroyRecognizer() {
        handler.removeCallbacks(watchdog)
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Exception) {
        }
        recognizer = null
        listening = false
    }

    // ---------------------------------------------------------------- notification

    private fun startAsForeground() {
        val notification = buildNotification()
        // FOREGROUND_SERVICE_TYPE_MICROPHONE exists since API 30 (Android 11);
        // below that the plain overload is used.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            startForeground(
                NOTIF_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            )
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.wake_channel),
                NotificationManager.IMPORTANCE_LOW
            ).apply { setShowBadge(false) }
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setSmallIcon(R.drawable.ic_jarvis)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.wake_notification))
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }
}
