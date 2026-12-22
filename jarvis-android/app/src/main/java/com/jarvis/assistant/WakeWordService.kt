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

        /** Resumes the wake loop without starting a new service (safe from background). */
        fun resume() {
            pauseRequested = false
            val s = instance ?: return
            s.handler.post {
                if (!pauseRequested && !s.destroyed && !s.listening && !OverlayHud.isVisible()) {
                    s.listenOnce()
                }
            }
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
    private val handler = Handler(Looper.getMainLooper())
    private val wakeRegex = Regex("\\bjarvis\\b", RegexOption.IGNORE_CASE)

    private val restartRunnable = Runnable {
        if (!pauseRequested && !listening && !OverlayHud.isVisible()) listenOnce()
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
        // but never while the app itself is open (pauseRequested).
        if (!pauseRequested && !listening && !OverlayHud.isVisible()) listenOnce()
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        destroyed = true
        instance = null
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

    private fun listenOnce() {
        if (destroyed || listening || pauseRequested) return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            stopSelf()
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) return

        try {
            destroyRecognizer()
            val r = SpeechRecognizer.createSpeechRecognizer(this)
            recognizer = r
            r.setRecognitionListener(listener)
            listening = true
            sessionStartedAt = System.currentTimeMillis()
            r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                // Keep the session open longer between words so the mic indicator
                // stays steady instead of flickering on/off every second.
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
            scheduleRestart(2_000)
        }
    }

    private val listener = object : RecognitionListener {
        override fun onPartialResults(partialResults: Bundle?) = maybeWake(partialResults)
        override fun onResults(results: Bundle?) = maybeWake(results)

        private fun maybeWake(bundle: Bundle?) {
            val text = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull() ?: return
            failStreak = 0
            if (wakeRegex.containsMatchIn(text)) {
                listening = false
                handler.post {
                    destroyRecognizer()
                    OverlayHud.show(this@WakeWordService)
                }
            }
        }

        override fun onError(error: Int) {
            listening = false
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                stopSelf()
                return
            }
            // Exponential backoff: quick consecutive failures (speech timeout,
            // recognizer busy) slow the loop down instead of spamming the mic.
            val quickFail = System.currentTimeMillis() - sessionStartedAt < 3_000
            failStreak = if (quickFail) failStreak + 1 else 0
            val delay = when {
                error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> 2_500L
                else -> (700L * (1 shl failStreak.coerceAtMost(3))).coerceAtLeast(700L)
            }
            scheduleRestart(delay)
        }

        override fun onEndOfSpeech() {}
        override fun onReadyForSpeech(params: Bundle?) {
            sessionStartedAt = System.currentTimeMillis()
        }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
    }

    private fun scheduleRestart(delayMs: Long) {
        handler.removeCallbacks(restartRunnable)
        handler.postDelayed(restartRunnable, delayMs)
    }

    private fun destroyRecognizer() {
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
