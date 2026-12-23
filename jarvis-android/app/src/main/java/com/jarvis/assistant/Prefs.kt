package com.jarvis.assistant

import android.content.Context
import org.json.JSONObject

/** Shared preferences used by both the WebView HUD and the native overlay. */
object Prefs {

    private const val NAME = "jarvis_prefs"

    private fun sp(c: Context) = c.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    fun saveAiConfig(c: Context, json: String): String = try {
        val o = JSONObject(json)
        sp(c).edit()
            .putString("apiKey", o.optString("apiKey"))
            .putString("model", o.optString("model").ifBlank { "gpt-4o-mini" })
            .putString("provider", o.optString("provider").ifBlank { "openai" })
            .putString("baseUrl", o.optString("baseUrl"))
            .apply()
        "ok"
    } catch (e: Exception) {
        "error: ${e.message}"
    }

    fun apiKey(c: Context): String = sp(c).getString("apiKey", "") ?: ""
    fun model(c: Context): String = sp(c).getString("model", "gpt-4o-mini") ?: "gpt-4o-mini"
    fun provider(c: Context): String = sp(c).getString("provider", "openai") ?: "openai"
    fun baseUrl(c: Context): String = sp(c).getString("baseUrl", "") ?: ""
    fun voiceReplies(c: Context): Boolean = sp(c).getBoolean("voiceReplies", true)
    fun wakeEnabled(c: Context): Boolean = sp(c).getBoolean("wakeEnabled", true)
    fun wakePhrase(c: Context): String =
        sp(c).getString("wakePhrase", "Jarvis")?.trim()?.takeIf { it.isNotEmpty() } ?: "Jarvis"
    fun setWakePhrase(c: Context, phrase: String) {
        sp(c).edit()
            .putString("wakePhrase", phrase.trim().takeIf { it.isNotEmpty() } ?: "Jarvis")
            .apply()
    }
    fun setWakeEnabled(c: Context, enabled: Boolean) {
        sp(c).edit().putBoolean("wakeEnabled", enabled).apply()
    }
}
