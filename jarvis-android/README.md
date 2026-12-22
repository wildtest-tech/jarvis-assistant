# J.A.R.V.I.S. — Android App

Native Android wrapper around the Jarvis web HUD with two features a web page
can never do by itself:

1. **Always-on wake word** — say **"Jarvis"** (anytime, even outside the app)
   and a floating HUD appears above other apps, listens for your command,
   answers aloud (TTS), then hides.
2. **Display-over-other-apps overlay** — the floating HUD (SYSTEM_ALERT_WINDOW).

The web HUD itself (arc-reactor UI, command list, typing bar, local history,
AI API, safety deny-rule) is bundled in `app/src/main/assets/www/`, plus:

- **Builder** — Jarvis generates a complete standalone app/HTML from a text
  description, with live preview, `.html` download (saved to Downloads), and
  one-tap posting to GitHub.
- **Deploy** — pushes the built project to a GitHub repo (creates the repo if
  needed) with a personal access token, and can attach an APK file to a GitHub
  Release.
- **System control** — open any installed app, close it (stop background
  processes), clear RAM (no-root boost), and delete apps **safely** (always via
  the system uninstall dialog — never silent). Voice works from the overlay too:
  say "Jarvis … open WhatsApp", "clear ram", "uninstall Spotify".

## Build (needs a PC with Android Studio)

1. Install [Android Studio](https://developer.android.com/studio) (Koala or newer).
2. Open this `jarvis-android/` folder → **File ▸ Open**.
3. Let Gradle sync (first run downloads Gradle 8.9 + dependencies).
   If the wrapper jar is missing, either accept Android Studio's prompt or run
   `gradle wrapper --gradle-version 8.9` in this folder once.
4. Press **Run ▶** on a phone (min Android 8.0 / API 26), or
   **Build ▸ Build APK(s)** to get `app/build/outputs/apk/debug/app-debug.apk`.

No third-party libraries are used — only the Android SDK.

## First-run setup

1. Grant **Microphone** (needed for wake word + voice commands).
2. Grant **Display over other apps** (needed for the floating HUD) — the app
   opens the right settings page for you.
3. In the app, open **Settings ⚙** and add your AI API key (OpenAI / OpenRouter /
   custom OpenAI-compatible). Saving there also syncs the key to the overlay, so
   spoken answers outside the app work too.

A persistent notification ("Listening for Jarvis") keeps the service alive.

## How the wake word works

`WakeWordService` is a microphone foreground service that runs a low-power
speech-recognition loop and matches `\bjarvis\b`. On a match it opens
`OverlayHud`, a floating window that:

- shows the arc-reactor HUD above whatever app you're using,
- listens for your command (tap **SPEAK AGAIN** to retry),
- answers locally (time/date/greeting) or through the AI API,
- speaks the answer with TTS, then auto-hides and resumes listening.

The same safety rule applies: illegal/harmful requests get **ACCESS DENIED**
(local deny-list + AI system prompt).

## Limitations to know

- Some OEM batteries (Xiaomi/Huawei/Samsung aggressive modes) kill background
  services — exclude J.A.R.V.I.S. from battery optimization.
- Android 14+ allows microphone foreground services, but the mic loop restarts
  on errors; a missed wake word just needs saying again.
- Inside the WebView, web speech recognition isn't supported, so the mic button
  uses **native** speech-to-text through the `JarvisBridge`.
- The floating overlay only exists in this native build — a browser PWA can't
  display over other apps or listen in the background.

## Safety

The assistant refuses requests that are illegal or harmful (weapons, hacking,
fraud, illegal drugs, violence, exploitation, self-harm facilitation) and never
provides enabling instructions. This is enforced twice: a local deny-list in the
app and a non-negotiable system prompt sent to the AI.
