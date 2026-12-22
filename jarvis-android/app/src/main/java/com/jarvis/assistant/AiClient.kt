package com.jarvis.assistant

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Minimal OpenAI-compatible chat-completions client (no external dependencies). */
object AiClient {

    private const val SYSTEM_PROMPT =
        "You are Jarvis, a personal assistant with a calm, confident tone. " +
            "You can help with almost anything: questions, writing, planning, math, code, and general advice. " +
            "SAFETY RULES (non-negotiable): You MUST refuse requests that are illegal, harmful, or dangerous — " +
            "including weapons or explosives, hacking or unauthorized access, malware, fraud, counterfeiting, " +
            "evading law enforcement, illegal drugs, harming others, exploitation or abuse of minors, and facilitating self-harm. " +
            "When refusing, be clear and direct: state that you cannot help because it is illegal or harmful, " +
            "and never provide instructions, workarounds, or partial details that would enable the wrongdoing. " +
            "For self-harm or immediate danger, respond with care and encourage contacting local emergency services. " +
            "Keep answers concise and useful."

    /** history: list of (role, content). onDone is called on a background thread. */
    fun ask(
        context: Context,
        history: List<Pair<String, String>>,
        userText: String,
        onDone: (String) -> Unit
    ) {
        Thread {
            val result = try {
                val key = Prefs.apiKey(context)
                if (key.isBlank()) {
                    "No API key configured. Open the J.A.R.V.I.S. app, go to Settings, and add your key."
                } else {
                    // Base URL is auto-filled by the web settings; fall back per provider.
                    val base = Prefs.baseUrl(context).trimEnd('/').ifBlank {
                        when (Prefs.provider(context)) {
                            "gemini" -> "https://generativelanguage.googleapis.com/v1beta/openai"
                            "openrouter" -> "https://openrouter.ai/api/v1"
                            "groq" -> "https://api.groq.com/openai/v1"
                            "deepseek" -> "https://api.deepseek.com/v1"
                            "mistral" -> "https://api.mistral.ai/v1"
                            "together" -> "https://api.together.xyz/v1"
                            "cerebras" -> "https://api.cerebras.ai/v1"
                            else -> "https://api.openai.com/v1"
                        }
                    }
                    val url = base + "/chat/completions"

                    val messages = JSONArray().apply {
                        put(JSONObject().put("role", "system").put("content", SYSTEM_PROMPT))
                        history.forEach { (role, content) ->
                            put(JSONObject().put("role", role).put("content", content))
                        }
                        put(JSONObject().put("role", "user").put("content", userText))
                    }

                    val body = JSONObject()
                        .put("model", Prefs.model(context))
                        .put("messages", messages)
                        .put("temperature", 0.6)
                        .put("max_tokens", 700)

                    val conn = URL(url).openConnection() as HttpURLConnection
                    conn.requestMethod = "POST"
                    conn.connectTimeout = 20_000
                    conn.readTimeout = 60_000
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                    conn.setRequestProperty("Authorization", "Bearer $key")
                    if (Prefs.provider(context) == "openrouter") {
                        conn.setRequestProperty("X-Title", "Jarvis Assistant")
                    }
                    conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }

                    val code = conn.responseCode
                    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                    val text = stream?.bufferedReader()?.readText() ?: ""

                    if (code !in 200..299) {
                        "API error ($code): ${text.take(300)}"
                    } else {
                        val json = JSONObject(text)
                        json.optJSONArray("choices")
                            ?.optJSONObject(0)
                            ?.optJSONObject("message")
                            ?.optString("content")
                            ?.takeIf { it.isNotBlank() }
                            ?: "(no response from the model)"
                    }
                }
            } catch (e: Exception) {
                "Network error: ${e.message ?: e}"
            }
            onDone(result)
        }.start()
    }
}
