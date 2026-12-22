# J.A.R.V.I.S.

**Just A Rather Very Intelligent System** — a personal AI assistant with a movie-style arc-reactor HUD.

> **Made by two users: `shakamarrol` & `antiGem`**

## What's inside

| Folder | What it is |
| --- | --- |
| `jarvis/` | The web HUD (PWA). Runs in any browser, installable on Android like an app. |
| `jarvis-android/` | The native Android app: wake word, floating overlay, system control. |

## Features

- **AI brain** — connect an OpenAI / OpenRouter / custom OpenAI-compatible API key in Settings and ask anything.
- **Safety first** — requests that are illegal or harmful (weapons, hacking, fraud, illegal drugs, violence, exploitation, self-harm facilitation) are **denied** with a clear message. Enforced twice: a local deny-list and a non-negotiable AI system prompt.
- **Movie-style HUD** — rotating arc-reactor, listening / processing / speaking states.
- **Voice** — tap the mic to speak, get spoken replies (Web Speech API; native speech inside the Android app).
- **Command list** — one tap to run time, date, calculator, notes, open link, and more.
- **Easy typing** — always-visible input bar at the bottom of the screen.
- **Local history** — conversations saved on-device.
- **Builder** — describe an app and Jarvis generates a complete standalone HTML file with live preview + download.
- **Deploy** — push a built project to GitHub, and attach an APK to a GitHub Release.
- **System control** *(Android)* — open/close installed apps, clear RAM (no-root), and delete apps **safely** through the system uninstall dialog.
- **Wake word** *(Android)* — say **"Jarvis"** anytime, even outside the app, and a floating HUD appears over other apps, listens, answers aloud, and hides.

## Quick start (web)

Open `jarvis/index.html` in a browser (serve the folder over HTTP for the best experience), tap **Settings ⚙**, and add your API key. Add it to your home screen to use it like an app.

## Build the Android app

1. Open `jarvis-android/` in **Android Studio** (Koala or newer).
2. Let Gradle sync, then **Run ▶** on a phone (Android 8.0+), or **Build ▸ Build APK(s)**.
3. On first launch grant **Microphone** and **Display over other apps**, then add your API key in Settings.

No third-party libraries — only the Android SDK. See `jarvis-android/README.md` for details.

## Safety

J.A.R.V.I.S. assists with almost anything legal and safe, and refuses requests that are illegal, harmful, or dangerous. It never provides instructions or workarounds that would enable wrongdoing.

## Credits

- **user 1: shakamarrol**
- **user 2: antiGem**
