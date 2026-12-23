package com.jarvis.assistant

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * One-shot native speech-to-text used by the WebView mic button.
 * Must be called on the main thread.
 */
object NativeSpeech {

    private var recognizer: SpeechRecognizer? = null

    fun start(activity: Activity, onResult: (String) -> Unit) =
        startInternal(activity, onResult, allowRetry = true)

    private fun startInternal(activity: Activity, onResult: (String) -> Unit, allowRetry: Boolean) {
        stop()
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            onResult("")
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            onResult("")
            return
        }

        val r = SpeechRecognizer.createSpeechRecognizer(activity)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle?) {
                val text =
                    results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                        ?: ""
                stop()
                onResult(text)
            }

            override fun onError(error: Int) {
                // First attempt right after opening the app often fails while the
                // Google recognizer service warms up (CLIENT/BUSY), and NO_MATCH /
                // SPEECH_TIMEOUT happen if speech starts a moment late. Retry once
                // automatically so a single mic tap always works.
                val retryable = error == SpeechRecognizer.ERROR_CLIENT ||
                    error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ||
                    error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                if (allowRetry && retryable) {
                    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                        startInternal(activity, onResult, allowRetry = false)
                    }, 350)
                    return
                }
                stop()
                onResult("")
            }

            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })

        try {
            r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                    RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                )
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                // Give the user time to answer the mic before it times out.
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
            stop()
            onResult("")
        }
    }

    fun stop() {
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Exception) {
        }
        recognizer = null
    }
}
