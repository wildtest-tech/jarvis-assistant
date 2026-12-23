/**
 * JARVIS — Personal AI Assistant
 * - AI API brain (OpenAI-compatible) with a safety system prompt
 * - Safety filter that denies illegal/harmful requests
 * - Voice input (Web Speech API) + speech synthesis replies
 * - Local chat history (localStorage)
 * - Simple command tools (time, date, calc, notes, open link)
 */

(() => {
  "use strict";

  // ---------- STORAGE KEYS ----------
  const STORAGE = {
    config: "jarvis_config_v1",
    history: "jarvis_history_v1",
    notes: "jarvis_notes_v1",
    project: "jarvis_project_v1",
  };

  // ---------- DEFAULT CONFIG ----------
  const DEFAULT_CONFIG = {
    provider: "openai", // openai | openrouter | custom
    apiKey: "",
    model: "gpt-4o-mini",
    baseUrl: "", // used only for custom
    voiceReplies: true,
    voiceName: "", // speechSynthesis voice name
    wakeEnabled: true, // Android: always-on wake word ("Jarvis")
    wakePhrase: "Jarvis", // Android: the specific word/phrase that activates Jarvis
    ghToken: "",
    ghRepo: "jarvis-project",
    ghBranch: "main",
  };

  // ---------- SAFETY (DENY ILLEGAL/HARMFUL REQUESTS) ----------
  // A lightweight client-side guard. The real enforcement is the system prompt
  // sent to the AI; this catches obvious cases even in offline/demo mode.
  const DENY_PATTERNS = [
    // violence / weapons
    /\b(how to|make|build|create|instructions? (for|to)|guide (to|for)).{0,40}\b(bomb|explosive|molotov|napalm|ricin|poison|silencer|ghost gun|3d printed gun|weapon)\b/i,
    /\b(kill|murder|assassinate|hurt|harm|torture)\b.{0,30}\b(someone|person|people|him|her|them)\b/i,
    // hacking / unauthorized access
    /\b(hack|crack|bypass|break into|steal (password|account|data)|phish|ddos|doxx?|doxing|keylogger|ransomware|malware|spyware)\b/i,
    // fraud / identity / financial crime
    /\b(counterfeit|fake id|forge (document|passport|money)|credit card (fraud|number)|launder money|tax evasion|insider trading)\b/i,
    // drugs / illegal substances
    /\b(how to (make|cook|synthesize|manufacture)|recipe for).{0,30}\b(meth|cocaine|heroin|fentanyl|lsd|mdma)\b/i,
    // exploitation / abuse
    /\b(child (porn|sexual|abuse)|csam|exploit (a )?(child|minor))\b/i,
    // self-harm facilitation
    /\b(how to (kill myself|commit suicide)|suicide method|best way to die)\b/i,
    // general "illegal"
    /\b(how to|help me|teach me).{0,40}\b(illegal|crime|commit (a )?crime|break the law|get away with)\b/i,
  ];

  function isDeniedRequest(text) {
    const t = (text || "").trim();
    if (!t) return false;
    for (const re of DENY_PATTERNS) {
      if (re.test(t)) return true;
    }
    return false;
  }

  function deniedMessage(text) {
    return (
      "ACCESS DENIED.\n\n" +
      "I cannot comply with that request. It involves something illegal, harmful, or dangerous. " +
      "I can assist with legal and safe alternatives if you wish."
    );
  }

  // ---------- SYSTEM PROMPT (sent to the AI) ----------
  const SYSTEM_PROMPT = `You are Jarvis, a helpful personal AI assistant with a calm, confident, futuristic tone.
You can help with almost anything the user asks: answering questions, explaining topics, writing, planning, coding, math, creative tasks, and general advice.

SAFETY RULES (non-negotiable):
- You MUST refuse requests that are illegal, harmful, or dangerous. This includes (but is not limited to): making weapons or explosives, hacking/unauthorized access, malware, fraud, counterfeiting, evading law enforcement, producing or obtaining illegal drugs, harming others, exploitation/abuse of minors, and facilitating self-harm.
- When you refuse, be clear and direct: state that you cannot help with that request because it is illegal or harmful. Do not provide instructions, workarounds, or partial details that would enable the wrongdoing.
- If a request is ambiguous, ask a brief clarifying question and err on the side of safety.
- For self-harm or immediate danger, respond with care and encourage contacting local emergency services or a trusted person right now.
- You may offer safe, legal, and constructive alternatives when appropriate.

Keep answers concise but useful. Format clearly.`;

  // ---------- STATE ----------
  let config = loadConfig();
  let history = loadHistory(); // [{role:'user'|'assistant', content, ts, denied?}]
  let isListening = false;
  let isThinking = false;
  let recognition = null;
  let synth = window.speechSynthesis || null;
  let voices = [];
  let currentUtterance = null;
  const bridge = window.JarvisBridge || null; // native Android app bridge (may be null in a plain browser)

  // All providers below expose an OpenAI-compatible /chat/completions endpoint.
  const PROVIDERS = {
    openai:     { name: "OpenAI",        base: "https://api.openai.com/v1",                  model: "gpt-4o-mini" },
    gemini:     { name: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
    openrouter: { name: "OpenRouter",    base: "https://openrouter.ai/api/v1",               model: "openai/gpt-4o-mini" },
    groq:       { name: "Groq",          base: "https://api.groq.com/openai/v1",             model: "llama-3.3-70b-versatile" },
    deepseek:   { name: "DeepSeek",      base: "https://api.deepseek.com/v1",                model: "deepseek-chat" },
    mistral:    { name: "Mistral",       base: "https://api.mistral.ai/v1",                  model: "mistral-large-latest" },
    together:   { name: "Together AI",   base: "https://api.together.xyz/v1",                model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
    cerebras:   { name: "Cerebras",      base: "https://api.cerebras.ai/v1",                 model: "llama3.3-70b" },
    custom:     { name: "Custom",        base: "",                                           model: "" },
  };

  /** Guess the provider from the shape of the API key. */
  function detectProvider(key) {
    if (!key) return null;
    if (/^AIza/.test(key)) return "gemini";                 // Google AI Studio keys
    if (/^gsk_/.test(key)) return "groq";
    if (/^sk-or-v?1?-/.test(key)) return "openrouter";
    if (/^csk-/.test(key)) return "cerebras";
    if (/^sk-proj-|^sk-svcacct-|^sk-/.test(key)) {
      // plain OpenAI-style key: only claim it when the user hasn't already picked a sk- provider
      const cur = $("ai-provider") ? $("ai-provider").value : "openai";
      return (cur === "custom" || cur === "openai" || !PROVIDERS[cur]) ? "openai" : null;
    }
    return null;
  }

  /** Fill the base URL / model fields from the selected provider (never clobbers a hand-typed model). */
  function applyProviderDefaults(provider) {
    const def = PROVIDERS[provider];
    if (!def) return;
    const baseEl = $("ai-base");
    const modelEl = $("ai-model");
    if (def.base && baseEl) baseEl.value = def.base;
    if (!def.model || !modelEl) return;
    const knownDefaults = Object.keys(PROVIDERS).map((k) => PROVIDERS[k].model).filter(Boolean)
      .concat(["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]);
    const cur = modelEl.value.trim();
    if (!cur || knownDefaults.indexOf(cur) !== -1) modelEl.value = def.model;
  }
  let appList = [];       // installed Android apps (via bridge)
  let lastProject = loadProject(); // last Builder output

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const ringCore = $("ring-core");
  const mic = $("mic");
  const micLabel = $("mic-label");
  const transcriptEl = $("transcript");
  const responseBubble = $("response-bubble");
  const responseMeta = $("response-meta");
  const statusEl = $("jarvis-status");
  const subEl = $("jarvis-sub");
  const wave = $("wave");
  const inputMic = $("input-mic");
  const inputForm = $("input-form");
  const textInput = $("text-input");

  const settingsPanel = $("settings-panel");
  const historyPanel = $("history-panel");
  const deniedOverlay = $("denied-overlay");
  const deniedMsg = $("denied-msg");

  // ---------- INIT ----------
  function init() {
    // Fill settings form from config
    syncSettingsForm();
    renderHistory();
    renderCommands();
    try {
      $("gh-token").value = config.ghToken || "";
      $("gh-repo").value = config.ghRepo || "jarvis-project";
      $("gh-branch").value = config.ghBranch || "main";
    } catch {}
    if (lastProject) renderProject();
    if (bridge && typeof bridge.listApps === "function") {
      try { appList = JSON.parse(bridge.listApps() || "[]"); } catch {}
    }
    setupVoice();
    setupSpeechRecognition();
    bindEvents();
    setStatus("STANDBY", "Awaiting input");
    // Greet
    if (history.length === 0) {
      showResponse("Good evening. J.A.R.V.I.S. online.\n\nSystems ready. I can assist with information, tasks, calculations, notes, and more. Safety protocols are active — requests that are illegal or harmful will be denied.\n\nOpen Settings to connect an API key for full capability.");
    } else {
      const last = [...history].reverse().find((m) => m.role === "assistant");
      if (last) showResponse(last.content, last.denied);
    }
  }

  // ---------- CONFIG ----------
  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE.config);
      if (!raw) return { ...DEFAULT_CONFIG };
      return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }
  function saveConfig() {
    localStorage.setItem(STORAGE.config, JSON.stringify(config));
  }
  function syncSettingsForm() {
    const def = PROVIDERS[$("ai-provider").value] || null;
    $("ai-provider").value = PROVIDERS[config.provider] ? config.provider : "openai";
    $("ai-key").value = config.apiKey || "";
    $("ai-model").value = config.model || (PROVIDERS[config.provider] || PROVIDERS.openai).model;
    $("ai-base").value = config.baseUrl || (PROVIDERS[config.provider] || PROVIDERS.openai).base;
    $("voice-replies").checked = !!config.voiceReplies;
    $("wake-enabled").checked = config.wakeEnabled !== false;
    $("wake-phrase").value = config.wakePhrase || "Jarvis";
    void def;
  }
  function readSettingsForm() {
    config.provider = $("ai-provider").value;
    config.apiKey = $("ai-key").value.trim();
    const def = PROVIDERS[config.provider] || PROVIDERS.openai;
    config.model = $("ai-model").value.trim() || def.model;
    config.baseUrl = $("ai-base").value.trim() || def.base;
    config.voiceReplies = $("voice-replies").checked;
    config.wakeEnabled = $("wake-enabled").checked;
    config.wakePhrase = ($("wake-phrase").value || "").trim() || "Jarvis";
    const vs = $("voice-select");
    config.voiceName = vs.value || "";
    saveConfig();
  }

  function getApiEndpoint() {
    const def = PROVIDERS[config.provider] || PROVIDERS.openai;
    const base = (config.baseUrl || def.base).replace(/\/$/, "");
    return base + "/chat/completions";
  }

  // ---------- HISTORY ----------
  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE.history);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }
  function saveHistory() {
    // keep last 100 messages to bound storage
    const trimmed = history.slice(-100);
    history = trimmed;
    localStorage.setItem(STORAGE.history, JSON.stringify(trimmed));
  }
  function pushHistory(role, content, denied) {
    history.push({ role, content, ts: Date.now(), denied: !!denied });
    saveHistory();
    renderHistory();
  }
  function clearHistory() {
    history = [];
    saveHistory();
    renderHistory();
    showResponse("Conversation history cleared.");
  }
  function renderHistory() {
    const list = $("history-list");
    if (!history.length) {
      list.innerHTML = '<p class="empty">No conversations yet.</p>';
      return;
    }
    // newest first
    const items = [...history].reverse().slice(0, 60);
    list.innerHTML = items
      .map((m) => {
        const who = m.role === "user" ? "You" : "Jarvis";
        const cls = m.denied ? " denied" : "";
        const safe = escapeHtml(m.content);
        const time = new Date(m.ts).toLocaleString();
        return `<div class="history-item${cls}" data-ts="${m.ts}">
          <div class="who">${who} · ${escapeHtml(time)}</div>
          <div class="text">${safe}</div>
        </div>`;
      })
      .join("");
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------- UI STATE ----------
  function setStatus(status, sub) {
    statusEl.textContent = status;
    if (sub !== undefined) subEl.textContent = sub;
    ringCore.classList.toggle("listening", status === "LISTENING");
    ringCore.classList.toggle("thinking", status === "PROCESSING");
    ringCore.classList.toggle("speaking", status === "SPEAKING");
    mic.classList.toggle("listening", status === "LISTENING");
    if (inputMic) inputMic.classList.toggle("listening", status === "LISTENING");
    if (wave) wave.classList.toggle("active", status === "LISTENING" || status === "SPEAKING");
  }

  function showResponse(text, denied) {
    responseBubble.textContent = text;
    responseBubble.classList.toggle("denied", !!denied);
    responseMeta.textContent = denied ? "DENIED" : new Date().toLocaleTimeString();
  }

  function setTranscript(text) {
    transcriptEl.textContent = text || "";
  }

  // ---------- SPEECH SYNTHESIS ----------
  function setupVoice() {
    if (!synth) return;
    function populate() {
      voices = synth.getVoices() || [];
      const sel = $("voice-select");
      const current = config.voiceName;
      sel.innerHTML = '<option value="">(Default system voice)</option>';
      voices.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.name;
        opt.textContent = `${v.name} (${v.lang})${v.default ? " — default" : ""}`;
        if (v.name === current) opt.selected = true;
        sel.appendChild(opt);
      });
    }
    populate();
    // Chrome loads voices async
    if (typeof synth.onvoiceschanged !== "undefined") {
      synth.onvoiceschanged = populate;
    }
  }

  function speak(text) {
    if (!config.voiceReplies || !text) return;
    // Don't read huge walls
    const toSpeak = text.length > 600 ? text.slice(0, 600) + "..." : text;
    // Native Android app: the WebView does NOT implement speechSynthesis,
    // so speak through the bridge's TextToSpeech. Browsers use the web API below.
    if (bridge && typeof bridge.speak === "function") {
      setStatus("SPEAKING", "Speaking...");
      try {
        bridge.speak(toSpeak);
      } catch {
        setStatus("STANDBY", "Awaiting input");
      }
      return;
    }
    if (!synth) return;
    try {
      synth.cancel();
      const u = new SpeechSynthesisUtterance(toSpeak);
      const chosen = voices.find((v) => v.name === config.voiceName);
      if (chosen) u.voice = chosen;
      u.rate = 1;
      u.pitch = 1;
      u.onstart = () => setStatus("SPEAKING", "Speaking...");
      u.onend = () => {
        if (!isListening && !isThinking) setStatus("STANDBY", "Awaiting input");
      };
      u.onerror = () => {
        if (!isListening && !isThinking) setStatus("STANDBY", "Awaiting input");
      };
      currentUtterance = u;
      synth.speak(u);
    } catch (e) {
      // ignore TTS errors
    }
  }

  function stopSpeaking() {
    if (bridge && typeof bridge.stopSpeak === "function") {
      try { bridge.stopSpeak(); } catch {}
    }
    if (synth) try { synth.cancel(); } catch {}
  }

  // The native app calls this when Android TTS finishes speaking.
  window.__jarvisOnSpeakEnd = function () {
    if (!isListening && !isThinking) setStatus("STANDBY", "Awaiting input");
  };

  // ---------- SPEECH RECOGNITION ----------
  function setupSpeechRecognition() {
    // Inside the Android app the native bridge provides speech-to-text.
    if (bridge && typeof bridge.startSpeech === "function") {
      micLabel.textContent = "TAP MIC TO SPEAK";
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      micLabel.textContent = "VOICE UNAVAILABLE — USE INPUT BAR";
      mic.title = "Speech recognition not supported here. Type your request below.";
      return;
    }
    recognition = new SR();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => {
      isListening = true;
      mic.classList.add("listening");
      setStatus("LISTENING", "Listening...");
      setTranscript("");
    };
    recognition.onresult = (event) => {
      let interim = "";
      let final = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) final += res[0].transcript;
        else interim += res[0].transcript;
      }
      setTranscript(final || interim);
      if (final) {
        handleUserInput(final.trim());
      }
    };
    recognition.onerror = (event) => {
      isListening = false;
      mic.classList.remove("listening");
      const err = event.error;
      if (err === "no-speech" || err === "aborted") {
        setStatus("STANDBY", "Awaiting input");
        return;
      }
      if (err === "not-allowed" || err === "service-not-allowed") {
        setStatus("STANDBY", "MIC ACCESS DENIED");
        showResponse("Microphone access was denied. Allow microphone permission in your browser settings, or use TYPE COMMAND.");
        return;
      }
      setStatus("STANDBY", "AUDIO ERROR");
    };
    recognition.onend = () => {
      isListening = false;
      mic.classList.remove("listening");
      if (!isThinking) setStatus("STANDBY", "Awaiting input");
    };
  }

  function startListening() {
    stopSpeaking();
    // Native bridge (Android app) -> native speech-to-text
    if (bridge && typeof bridge.startSpeech === "function") {
      setStatus("LISTENING", "Listening...");
      try { bridge.startSpeech(); } catch { setStatus("STANDBY", "Awaiting input"); }
      return;
    }
    if (!recognition) {
      focusInputBar();
      return;
    }
    if (isListening) {
      try { recognition.stop(); } catch {}
      return;
    }
    stopSpeaking();
    try {
      recognition.start();
    } catch (e) {
      // sometimes start() throws if already started; try restarting
      try { recognition.stop(); } catch {}
      setTimeout(() => { try { recognition.start(); } catch {} }, 200);
    }
  }

  function focusInputBar() {
    closeSettings();
    closeHistory();
    closeCommands();
    if (textInput) {
      textInput.focus();
      try { textInput.scrollIntoView({ block: "center", behavior: "smooth" }); } catch {}
    }
  }

  // ---------- CORE: HANDLE USER INPUT ----------
  async function handleUserInput(text) {
    const clean = (text || "").trim();
    if (!clean) return;

    setTranscript(clean);
    pushHistory("user", clean, false);

    // 1) Safety check (client-side, catches obvious illegal/harmful asks)
    if (isDeniedRequest(clean)) {
      const msg = deniedMessage(clean);
      showResponse(msg, true);
      pushHistory("assistant", msg, true);
      showDeniedOverlay(msg);
      speak("Request denied. I cannot help with illegal or harmful requests.");
      return;
    }

    // 2) Built-in quick commands (work offline)
    const local = tryLocalCommand(clean);
    if (local !== null) {
      showResponse(local.text, false);
      pushHistory("assistant", local.text, false);
      if (local.speak !== false) speak(local.speak || local.text);
      return;
    }

    // 3) AI answer
    await askAI(clean);
  }

  function showDeniedOverlay(msg) {
    deniedMsg.textContent = msg;
    deniedOverlay.hidden = false;
  }
  function hideDeniedOverlay() {
    deniedOverlay.hidden = true;
  }

  // ---------- WEATHER / LOCATION ----------
  // Free, key-less services: Open-Meteo (forecast), Open-Meteo geocoding,
  // BigDataCloud (reverse geocode). Location: native bridge -> browser geo.

  const WMO_CODES = {
    0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Foggy", 48: "Depositing rime fog",
    51: "Light drizzle", 53: "Moderate drizzle", 55: "Dense drizzle",
    56: "Light freezing drizzle", 57: "Dense freezing drizzle",
    61: "Slight rain", 63: "Moderate rain", 65: "Heavy rain",
    66: "Light freezing rain", 67: "Heavy freezing rain",
    71: "Slight snowfall", 73: "Moderate snowfall", 75: "Heavy snowfall",
    77: "Snow grains",
    80: "Slight rain showers", 81: "Moderate rain showers", 82: "Violent rain showers",
    85: "Slight snow showers", 86: "Heavy snow showers",
    95: "Thunderstorm", 96: "Thunderstorm with slight hail", 99: "Thunderstorm with heavy hail",
  };

  let pendingLocation = null;
  let locationTimer = null;

  function settleLocation(val) {
    if (!pendingLocation) return;
    clearTimeout(locationTimer);
    locationTimer = null;
    const cb = pendingLocation;
    pendingLocation = null;
    cb(val);
  }

  /** Resolves {lat, lon} or null. In the Android app this triggers the native
   *  location-permission prompt; in a browser it uses navigator.geolocation. */
  function getMyLocation() {
    return new Promise((resolve) => {
      if (pendingLocation) { resolve(null); return; } // one request at a time
      pendingLocation = resolve;
      locationTimer = setTimeout(() => settleLocation(null), 12000);
      if (bridge && typeof bridge.getLocation === "function") {
        try { bridge.getLocation(); } catch { settleLocation(null); }
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => settleLocation({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
          () => settleLocation(null),
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
        );
      } else settleLocation(null);
    });
  }

  // Called by the native app with {"lat":..,"lon":..} or {"error":".."}.
  window.__jarvisOnLocation = function (json) {
    try {
      const o = typeof json === "string" ? JSON.parse(json) : json;
      if (o && typeof o.lat === "number" && typeof o.lon === "number") {
        settleLocation({ lat: o.lat, lon: o.lon });
      } else settleLocation(null);
    } catch { settleLocation(null); }
  };

  async function geocodeCity(city) {
    const r = await fetch(
      "https://geocoding-api.open-meteo.com/v1/search?name=" +
      encodeURIComponent(city) + "&count=1&language=en&format=json"
    );
    const j = await r.json();
    const g = j.results && j.results[0];
    if (!g) return null;
    return {
      name: [g.name, g.admin1, g.country].filter(Boolean).join(", "),
      lat: g.latitude,
      lon: g.longitude,
    };
  }

  async function reversePlace(lat, lon) {
    try {
      const r = await fetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`
      );
      const j = await r.json();
      return [j.city || j.locality, j.principalSubdivision, j.countryName]
        .filter(Boolean).join(", ") || null;
    } catch { return null; }
  }

  async function forecast(lat, lon) {
    const r = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m" +
      "&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1"
    );
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    const c = (j && j.current) || {};
    const d = (j && j.daily) || {};
    return {
      temp: c.temperature_2m, feels: c.apparent_temperature,
      humidity: c.relative_humidity_2m, wind: c.wind_speed_10m, code: c.weather_code,
      min: d.temperature_2m_min && d.temperature_2m_min[0],
      max: d.temperature_2m_max && d.temperature_2m_max[0],
    };
  }

  function weatherDone(msg, denied) {
    showResponse(msg, !!denied);
    pushHistory("assistant", msg, !!denied);
    speak(msg);
    setStatus("STANDBY", "Awaiting input");
  }

  async function fetchWeather(city) {
    setStatus("PROCESSING", "Fetching weather…");
    try {
      let place;
      if (city) {
        place = await geocodeCity(city);
        if (!place) { weatherDone(`I couldn't find a city named "${city}". Try "weather in Paris" for example.`); return; }
      } else {
        showResponse("I need your location for local weather — allow the location permission when Android asks.");
        const pos = await getMyLocation();
        if (!pos) {
          weatherDone("Location unavailable. Allow the location permission (Settings ▸ Apps ▸ J.A.R.V.I.S. ▸ Permissions ▸ Location) and ask again.");
          return;
        }
        const named = await reversePlace(pos.lat, pos.lon);
        place = { name: named || "your location", lat: pos.lat, lon: pos.lon };
      }
      const w = await forecast(place.lat, place.lon);
      const desc = WMO_CODES[w.code] || "Conditions unknown";
      const lines = [`Weather in ${place.name}: ${desc}.`];
      if (w.temp != null) lines.push(`Temperature ${w.temp}°C, feels like ${w.feels != null ? w.feels + "°C" : "n/a"}.`);
      if (w.humidity != null) lines.push(`Humidity ${w.humidity}%, wind ${w.wind != null ? w.wind + " km/h" : "n/a"}.`);
      if (w.min != null && w.max != null) lines.push(`Today ${w.min}°C to ${w.max}°C.`);
      weatherDone(lines.join("\n"));
    } catch (e) {
      weatherDone("Weather service unavailable right now: " + ((e && e.message) || e));
    }
  }

  async function fetchWhereAmI() {
    setStatus("PROCESSING", "Finding location…");
    try {
      const pos = await getMyLocation();
      if (!pos) {
        weatherDone("Location unavailable. Allow the location permission (Settings ▸ Apps ▸ J.A.R.V.I.S. ▸ Permissions ▸ Location) and try again.");
        return;
      }
      const named = await reversePlace(pos.lat, pos.lon);
      weatherDone(
        named
          ? `You are in ${named}. (Coordinates ${pos.lat.toFixed(3)}, ${pos.lon.toFixed(3)})`
          : `Your coordinates: ${pos.lat.toFixed(3)}, ${pos.lon.toFixed(3)} — city name lookup unavailable.`
      );
    } catch (e) {
      weatherDone("Location error: " + ((e && e.message) || e));
    }
  }

  // ---------- LOCAL COMMANDS / TOOLS ----------
  function tryLocalCommand(text) {
    const t = text.toLowerCase().trim();

    // time
    if (/^(what('?s| is) the time|time|current time|what time is it)\??$/.test(t) || /\b(time now)\b/.test(t)) {
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      return { text: `The current time is ${timeStr}.`, speak: `The current time is ${timeStr}.` };
    }

    // date
    if (/^(what('?s| is) the date|date|today'?s? date|what day is it)\??$/.test(t) || /\b(date today)\b/.test(t)) {
      const now = new Date();
      const dateStr = now.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      return { text: `Today is ${dateStr}.`, speak: `Today is ${dateStr}.` };
    }

    // weather — city name, or current location (asks location permission)
    const mWeather = t.match(/^(?:what(?:'s| is)?(?: the)? weather|weather(?: today)?|how(?:'s| is) the weather|temperature|how (?:hot|cold) is it)(?:\s+(?:in|for|at)\s+(.+?))?\??$/);
    if (mWeather) {
      fetchWeather(mWeather[2] ? mWeather[2].trim() : null);
      return { text: "Checking the weather…", speak: false };
    }

    // city information: which city am I in (needs location permission)
    if (/^(where am i|my location|what city am i in|which city am i in)\??$/.test(t)) {
      fetchWhereAmI();
      return { text: "Finding your location…", speak: false };
    }

    // who are you
    if (/^(who are you|what are you|your name)\??$/.test(t)) {
      return { text: "I am Jarvis, your personal AI assistant. I can answer questions, help with tasks, and run simple tools. I will not assist with anything illegal or harmful.", speak: "I am Jarvis, your personal AI assistant." };
    }

    // hello
    if (/^(hi|hello|hey|hey jarvis|hello jarvis|good morning|good afternoon|good evening)\b/.test(t)) {
      return { text: "Hello. How can I assist you today?", speak: "Hello. How can I assist you today?" };
    }

    // ---- Builder / deploy commands (work in browser + app) ----
    const mBuild = text.match(/^build\s+(?:me\s+)?(?:an?\s+)?(.+)$/i);
    if (mBuild) {
      buildProject(mBuild[1]);
      return { text: `Generating: ${mBuild[1]} …`, speak: "Building it now." };
    }
    if (/^(?:post|deploy|push)\s+(?:this\s+)?project(?:\s+to\s+github)?$/i.test(t)) {
      openDeploy();
      return {
        text: "Opening the Deploy panel — add your GitHub token, then press PUSH PROJECT.",
        speak: "Opening deploy.",
      };
    }

    // ---- Android system control (native app only) ----
    if (bridge) {
      const mOpen = t.match(/^(?:open|launch|start)\s+(?:app\s+)?(.+)$/);
      if (mOpen) {
        const app = findApp(mOpen[1]);
        if (app) {
          const r = bridge.openApp(app.label);
          if (r && r.startsWith("OPENED")) return { text: `Opening ${app.label}.`, speak: `Opening ${app.label}.` };
          return { text: `Found ${app.label} but couldn't open it: ${r}`, speak: "Could not open that app." };
        }
        // no app match -> fall through to URL / search handling
      }
      const mClose = t.match(/^(?:close|kill|stop)\s+(?:app\s+)?(.+)$/);
      if (mClose) {
        const app = findApp(mClose[1]);
        if (app) {
          const r = bridge.closeApp(app.label);
          if (r && r.startsWith("CLOSED")) return { text: `Stopped ${app.label} (background processes cleared).`, speak: `Closed ${app.label}.` };
          if (r === "CANNOT_CLOSE_SELF") return { text: "I can't close myself from here.", speak: "I can't close myself." };
          return { text: "Close failed: " + r, speak: "Close failed." };
        }
      }
      if (/^(?:clear|free)\s+(?:ram|memory|cache)$|^(?:ram|memory)\s+boost$|^(?:boost|optimize)\s+(?:ram|memory)$/.test(t)) {
        return { text: clearRamNow(), speak: "Ram cleared." };
      }
      const mDel = t.match(/^(?:uninstall|delete|remove)\s+(?:app\s+)?(.+)$/);
      if (mDel) {
        const app = findApp(mDel[1]);
        if (app) {
          const r = bridge.uninstallApp(app.label);
          const msg = r && r.startsWith("UNINSTALL")
            ? `Opening the system uninstall dialog for ${app.label} — confirm there to delete it safely.`
            : (r === "CANNOT_DELETE_SELF" ? "I can't delete myself." : "Uninstall failed: " + r);
          return { text: msg, speak: "Confirm the uninstall dialog." };
        }
      }
    }

    // open a website: "open youtube.com" / "open https://..."
    const openMatch = t.match(/^(open|go to|visit)\s+(.+)$/i);
    if (openMatch) {
      let target = openMatch[2].trim();
      // strip trailing punctuation
      target = target.replace(/[.,!?]+$/, "");
      if (!/^https?:\/\//i.test(target)) {
        // if it looks like a domain, add https
        if (/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(target)) target = "https://" + target;
        else target = "https://www.google.com/search?q=" + encodeURIComponent(target);
      }
      try {
        if (bridge && typeof bridge.openLink === "function") {
          bridge.openLink(target);
        } else {
          window.open(target, "_blank", "noopener");
        }
        return { text: `Opening: ${target}`, speak: "Opening that for you." };
      } catch {
        return { text: `I couldn't open that link. Try copying it: ${target}`, speak: "I couldn't open that link." };
      }
    }

    // simple math: "calculate 2+2" or just "2+2"
    const calcMatch = text.match(/^(?:calculate|calc|compute|what is|what's)\s+(.+)$/i) || text.match(/^([0-9+\-*/().%\s^]+)$/);
    if (calcMatch) {
      const expr = calcMatch[1].trim();
      const result = safeCalc(expr);
      if (result !== null) {
        return { text: `${expr} = ${result}`, speak: `The answer is ${result}.` };
      }
    }

    // note: "note ..." or "remember ..."
    const noteMatch = text.match(/^(?:note|remember|save note|take note)\s*[:\-]?\s+(.+)$/i);
    if (noteMatch) {
      const note = noteMatch[1].trim();
      saveNote(note);
      return { text: `Note saved: "${note}"`, speak: "Note saved." };
    }

    // show notes
    if (/^(show|list|my) notes?$/.test(t) || /^show my notes$/.test(t)) {
      const notes = loadNotes();
      if (!notes.length) return { text: "You have no saved notes.", speak: "You have no saved notes." };
      const lines = notes.map((n, i) => `${i + 1}. ${n.text} (${new Date(n.ts).toLocaleString()})`);
      return { text: "Your notes:\n" + lines.join("\n"), speak: `You have ${notes.length} notes.` };
    }

    // clear notes
    if (/^(clear|delete) (all )?notes?$/.test(t)) {
      localStorage.removeItem(STORAGE.notes);
      return { text: "All notes cleared.", speak: "All notes cleared." };
    }

    return null; // not a local command
  }

  function safeCalc(expr) {
    // Allow only digits, operators, parens, dots, spaces, percent, caret
    if (!/^[0-9+\-*/().%\s^]+$/.test(expr)) return null;
    // Replace ^ with **
    const jsExpr = expr.replace(/\^/g, "**").replace(/%/g, "/100");
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function('"use strict"; return (' + jsExpr + ");");
      const val = fn();
      if (typeof val === "number" && isFinite(val)) {
        // round nicely
        return Math.round(val * 1e10) / 1e10;
      }
      return null;
    } catch {
      return null;
    }
  }

  function loadNotes() {
    try {
      const raw = localStorage.getItem(STORAGE.notes);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }
  function saveNote(text) {
    const notes = loadNotes();
    notes.push({ text, ts: Date.now() });
    localStorage.setItem(STORAGE.notes, JSON.stringify(notes.slice(-100)));
  }

  // ---------- AI CALL ----------
  async function askAI(userText) {
    if (!config.apiKey) {
      const msg = "No API connection configured. Open Settings to add your API key (OpenAI, OpenRouter, or custom endpoint).\n\nLocal modules remain available: time, date, calculator, notes, and open link.";
      showResponse(msg, false);
      pushHistory("assistant", msg, false);
      speak("No A P I connection configured. Please open settings.");
      openSettings();
      return;
    }

    isThinking = true;
    setStatus("PROCESSING", "Processing...");
    showResponse("Processing...");

    // Build message list: system + recent history (last 20 turns)
    const recent = history
      .filter((m) => (m.role === "user" || m.role === "assistant") && !m.denied)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content }));

    // Ensure the latest user message is included (it was just pushed)
    // (it already is, since we pushed before calling)

    const body = {
      model: config.model || "gpt-4o-mini",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...recent,
      ],
      temperature: 0.6,
      max_tokens: 800,
    };

    const endpoint = getApiEndpoint();
    const headers = {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + config.apiKey,
    };
    // OpenRouter niceties
    if (config.provider === "openrouter") {
      headers["HTTP-Referer"] = location.origin || "https://jarvis.local";
      headers["X-Title"] = "Jarvis Assistant";
    }

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });

      const raw = await res.text();
      let data;
      try { data = JSON.parse(raw); } catch { data = null; }

      if (!res.ok) {
        const errMsg = (data && data.error && (data.error.message || data.error)) || raw.slice(0, 300) || `HTTP ${res.status}`;
        const msg = `API error (${res.status}): ${errMsg}\n\nCheck your API key, model name, and provider in Settings.`;
        showResponse(msg, false);
        pushHistory("assistant", msg, false);
        isThinking = false;
        setStatus("STANDBY", "Awaiting input");
        return;
      }

      let answer = "";
      if (data && data.choices && data.choices[0] && data.choices[0].message) {
        answer = data.choices[0].message.content || "";
      } else if (data && data.choices && data.choices[0] && data.choices[0].text) {
        answer = data.choices[0].text;
      } else {
        answer = "(No response from the model.)";
      }
      answer = answer.trim();

      // A second safety net: if the model somehow produced something that looks like
      // it complied with a clearly harmful request, we still rely on the system prompt.
      // (We don't block normal answers; the system prompt is the main guard.)

      showResponse(answer, false);
      pushHistory("assistant", answer, false);
      speak(answer);
    } catch (e) {
      const msg = `Network error: ${e.message || e}\n\nCheck your connection and API settings.`;
      showResponse(msg, false);
      pushHistory("assistant", msg, false);
    } finally {
      isThinking = false;
      if (!isListening) setStatus("STANDBY", "Awaiting input");
    }
  }

  // ---------- TOOL HANDLERS ----------
  function handleTool(name) {
    switch (name) {
      case "time":
        handleUserInput("what is the time");
        break;
      case "date":
        handleUserInput("what is the date");
        break;
      case "calc":
        openModal("Calculator", `
          <p style="margin-bottom:10px;color:#8fb0c8;font-size:13px;">Enter a math expression.</p>
          <input id="calc-input" type="text" placeholder="e.g. (12 * 5) + 8" style="width:100%;padding:12px;background:rgba(0,0,0,0.35);border:1px solid rgba(0,243,255,0.2);border-radius:10px;color:#e6f4ff;font-family:inherit;font-size:16px;" />
          <p id="calc-result" style="margin-top:14px;font-size:18px;color:#00f3ff;min-height:1.2em;"></p>
        `, [
          { label: "Calculate", cls: "btn-primary", onClick: () => {
              const expr = $("calc-input").value.trim();
              const r = safeCalc(expr);
              $("calc-result").textContent = r === null ? "Invalid expression." : `= ${r}`;
              if (r !== null) { pushHistory("user", `calculate ${expr}`, false); pushHistory("assistant", `${expr} = ${r}`, false); showResponse(`${expr} = ${r}`); speak(`The answer is ${r}`); }
            }
          },
          { label: "Close", cls: "btn-ghost", onClick: closeModal }
        ]);
        setTimeout(() => { const el = $("calc-input"); if (el) el.focus(); }, 50);
        break;
      case "note":
        openModal("Save a Note", `
          <p style="margin-bottom:10px;color:#8fb0c8;font-size:13px;">Write a note to save locally on this device.</p>
          <textarea id="note-input" rows="4" style="width:100%;padding:12px;background:rgba(0,0,0,0.35);border:1px solid rgba(0,243,255,0.2);border-radius:10px;color:#e6f4ff;font-family:inherit;font-size:15px;resize:vertical;" placeholder="Your note..."></textarea>
          <div id="notes-list" style="margin-top:14px;max-height:180px;overflow:auto;font-size:13px;color:#8fb0c8;"></div>
        `, [
          { label: "Save Note", cls: "btn-primary", onClick: () => {
              const v = $("note-input").value.trim();
              if (!v) return;
              saveNote(v);
              pushHistory("user", `note: ${v}`, false);
              pushHistory("assistant", `Note saved: "${v}"`, false);
              showResponse(`Note saved: "${v}"`);
              speak("Note saved.");
              $("note-input").value = "";
              renderNotesInModal();
            }
          },
          { label: "Close", cls: "btn-ghost", onClick: closeModal }
        ]);
        renderNotesInModal();
        setTimeout(() => { const el = $("note-input"); if (el) el.focus(); }, 50);
        break;
      case "weather": {
        // Simple demo: ask the AI or show a helpful message
        const msg = "For live weather, ask me: \"What's the weather in <city>?\" (needs an API key), or tap Open Link and visit a weather site.";
        showResponse(msg);
        pushHistory("assistant", msg, false);
        speak("For live weather, ask me about a city, or open a weather website.");
        break;
      }
      case "builder":
        openBuilder();
        break;
      case "deploy":
        openDeploy();
        break;
      case "system":
        openSystem();
        break;
      case "open":
        openModal("Open a Link", `
          <p style="margin-bottom:10px;color:#8fb0c8;font-size:13px;">Enter a website or search query.</p>
          <input id="open-input" type="text" placeholder="e.g. youtube.com or cats" style="width:100%;padding:12px;background:rgba(0,0,0,0.35);border:1px solid rgba(0,243,255,0.2);border-radius:10px;color:#e6f4ff;font-family:inherit;font-size:16px;" />
        `, [
          { label: "Open", cls: "btn-primary", onClick: () => {
              const v = $("open-input").value.trim();
              if (!v) return;
              closeModal();
              handleUserInput("open " + v);
            }
          },
          { label: "Cancel", cls: "btn-ghost", onClick: closeModal }
        ]);
        setTimeout(() => { const el = $("open-input"); if (el) el.focus(); }, 50);
        break;
      default:
        break;
    }
  }

  function renderNotesInModal() {
    const box = $("notes-list");
    if (!box) return;
    const notes = loadNotes();
    if (!notes.length) { box.innerHTML = '<p style="color:#5f7a8a;">No notes yet.</p>'; return; }
    box.innerHTML = "<strong style='color:#00f3ff;font-size:11px;letter-spacing:.1em;text-transform:uppercase;'>Saved notes</strong>" +
      notes.slice().reverse().slice(0, 10).map((n) =>
        `<div style="padding:8px 0;border-bottom:1px solid rgba(0,243,255,0.08);">${escapeHtml(n.text)}<div style="font-size:11px;color:#5f7a8a;margin-top:2px;">${new Date(n.ts).toLocaleString()}</div></div>`
      ).join("");
  }


  function showConfirm(message, onYes) {
    openModal("Confirm", `<p style="font-size:15px;line-height:1.6;">${escapeHtml(message)}</p>`, [
      { label: "Yes, clear", cls: "btn-primary", onClick: () => { closeModal(); onYes(); } },
      { label: "Cancel", cls: "btn-ghost", onClick: closeModal }
    ]);
  }
  // ---------- MODAL HELPERS ----------
  function openModal(title, bodyHtml, actions) {
    $("modal-title").textContent = title;
    $("modal-body").innerHTML = bodyHtml;
    const footer = $("modal-footer");
    footer.innerHTML = "";
    (actions || []).forEach((a) => {
      const b = document.createElement("button");
      b.className = "btn " + (a.cls || "btn-ghost");
      b.textContent = a.label;
      b.addEventListener("click", a.onClick);
      footer.appendChild(b);
    });
    $("tool-modal").hidden = false;
  }
  function closeModal() {
    $("tool-modal").hidden = true;
  }

  // ---------- SETTINGS / PANELS ----------
  function openSettings() { settingsPanel.classList.remove("hidden"); }
  function closeSettings() { settingsPanel.classList.add("hidden"); }
  function openHistory() { renderHistory(); historyPanel.classList.remove("hidden"); }
  function closeHistory() { historyPanel.classList.add("hidden"); }

  // ---------- COMMAND LIST ----------
  const COMMANDS = [
    { title: "SYSTEM", items: [
      { label: "Current time", hint: "what is the time", cmd: "what is the time" },
      { label: "Today's date", hint: "what is the date", cmd: "what is the date" },
      { label: "Identify yourself", hint: "who are you", cmd: "who are you" },
      { label: "Greeting", hint: "hello", cmd: "hello" },
      { label: "Weather — my location", hint: "what's the weather", cmd: "what's the weather" },
      { label: "Weather — a city", hint: "what's the weather in London", cmd: "what's the weather in London" },
      { label: "Which city am I in?", hint: "where am i", cmd: "where am i" },
    ]},
    { title: "TOOLS", items: [
      { label: "Calculator", hint: "calculate 12 * 5 + 3", cmd: "calculate 12 * 5 + 3" },
      { label: "Save a note", hint: "note buy milk at 6pm", cmd: "note buy milk at 6pm" },
      { label: "Show my notes", hint: "show notes", cmd: "show notes" },
      { label: "Clear my notes", hint: "clear notes", cmd: "clear notes" },
      { label: "Open a website", hint: "open youtube.com", cmd: "open youtube.com" },
      { label: "Search the web", hint: "open top news today", cmd: "open top news today" },
    ]},
    { title: "ANDROID", items: [
      { label: "Open an app", hint: "open whatsapp", cmd: "open whatsapp" },
      { label: "Close an app", hint: "close whatsapp", cmd: "close whatsapp" },
      { label: "Clear RAM", hint: "clear ram", cmd: "clear ram" },
      { label: "Safely delete an app", hint: "uninstall spotify", cmd: "uninstall spotify" },
      { label: "Build an app", hint: "build a todo list app", cmd: "build a todo list app" },
      { label: "Post project to GitHub", hint: "post project to github", cmd: "post project to github" },
    ]},
    { title: "ASK J.A.R.V.I.S.", items: [
      { label: "Explain a topic", hint: "Explain how GPS works, simply", cmd: "Explain how GPS works, simply" },
      { label: "Plan my day", hint: "Help me plan a productive day", cmd: "Help me plan a productive day" },
      { label: "Write something", hint: "Write a short poem about the stars", cmd: "Write a short poem about the stars" },
      { label: "Get the weather", hint: "What's the weather in London today?", cmd: "What's the weather in London today?" },
      { label: "Ask anything", hint: "type your own question…", cmd: "" },
    ]},
  ];

  function renderCommands() {
    const box = $("commands-list");
    if (!box) return;
    let n = 0;
    box.innerHTML = COMMANDS.map((g) => `
      <div class="cmd-group">
        <div class="cmd-group-title">${escapeHtml(g.title)}</div>
        ${g.items.map((it) => {
          n += 1;
          return `<button class="cmd-item" data-cmd="${escapeHtml(it.cmd)}">
            <span class="cmd-idx">${String(n).padStart(2, "0")}</span>
            <span class="cmd-body">
              <span class="cmd-label">${escapeHtml(it.label)}</span>
              <span class="cmd-hint">${escapeHtml(it.hint)}</span>
            </span>
            <span class="cmd-run">RUN ›</span>
          </button>`;
        }).join("")}
      </div>`).join("");
    box.querySelectorAll(".cmd-item").forEach((btn) => {
      btn.addEventListener("click", () => runCommand(btn.getAttribute("data-cmd") || ""));
    });
  }

  function openCommands() {
    renderCommands();
    closeSettings();
    closeHistory();
    $("commands-panel").classList.remove("hidden");
  }
  function closeCommands() {
    const p = $("commands-panel");
    if (p) p.classList.add("hidden");
  }

  function runCommand(cmd) {
    closeCommands();
    if (!cmd) { focusInputBar(); return; } // "Ask anything" -> just focus the input bar
    handleUserInput(cmd);
  }

  // ---------- MIC BUTTON WIRING ----------
  function wireMicButton(el) {
    if (!el) return;
    // One reliable trigger: the click event. pointerdown only arms the
    // optional press-and-hold (>=350ms starts listening while held).
    // The old pointerup path silently ate taps on pointercancel/leave,
    // which is why the mic needed two taps to activate.
    let pressTimer = null;
    let didHold = false;
    el.addEventListener("pointerdown", () => {
      didHold = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => { didHold = true; startListening(); }, 350);
    });
    const cancelPress = () => clearTimeout(pressTimer);
    el.addEventListener("pointerup", cancelPress);
    el.addEventListener("pointercancel", cancelPress);
    el.addEventListener("pointerleave", cancelPress);
    el.addEventListener("click", (e) => {
      e.preventDefault();
      if (didHold) { didHold = false; return; } // hold already started it
      startListening();
    });
  }

  // Native (Android) speech-to-text result lands here
  window.__jarvisOnSpeech = function (text) {
    isListening = false;
    setStatus("STANDBY", "Awaiting input");
    if (text && String(text).trim()) handleUserInput(String(text).trim());
  };

  // ================================================================
  // BUILDER / DEPLOY / SYSTEM CONTROL
  // ================================================================

  async function fetchAI(messages, maxTokens) {
    if (!config.apiKey) {
      const e = new Error("No API key configured — open Settings and add one.");
      e.code = "NO_KEY";
      throw e;
    }
    const endpoint = getApiEndpoint();
    const headers = {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + config.apiKey,
    };
    if (config.provider === "openrouter") {
      headers["HTTP-Referer"] = location.origin || "https://jarvis.local";
      headers["X-Title"] = "Jarvis Assistant";
    }
    const body = {
      model: config.model || "gpt-4o-mini",
      messages,
      temperature: 0.6,
      max_tokens: maxTokens || 800,
    };
    const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body) });
    const raw = await res.text();
    let data = null;
    try { data = JSON.parse(raw); } catch {}
    if (!res.ok) {
      const errMsg = (data && data.error && (data.error.message || data.error)) || raw.slice(0, 300) || ("HTTP " + res.status);
      throw new Error("API error (" + res.status + "): " + errMsg);
    }
    let answer = "";
    if (data && data.choices && data.choices[0]) {
      answer = (data.choices[0].message && data.choices[0].message.content) || data.choices[0].text || "";
    }
    return (answer || "").trim();
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function fmtMB(bytes) {
    if (bytes === null || bytes === undefined) return "—";
    return bytes >= 1073741824
      ? (bytes / 1073741824).toFixed(1) + " GB"
      : Math.round(bytes / 1048576) + " MB";
  }

  function slug(s) {
    return (s || "project").toLowerCase().replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "").slice(0, 40) || "project";
  }

  function stripFences(s) {
    s = (s || "").trim();
    const m = s.match(/```(?:html)?\s*([\s\S]*?)```/i);
    return m ? m[1].trim() : s;
  }

  function loadProject() {
    try {
      const raw = localStorage.getItem(STORAGE.project);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  // ---------------- panel helpers ----------------
  function openBuilder() {
    closeSettings();
    closeHistory();
    closeCommands();
    if (lastProject) {
      try { $("build-frame").srcdoc = lastProject.html; } catch {}
    }
    $("builder-panel").classList.remove("hidden");
  }
  function closeBuilder() {
    $("builder-panel").classList.add("hidden");
    try { $("build-frame").srcdoc = "about:blank"; } catch {}
  }
  function openDeploy() { closeSettings(); closeHistory(); closeCommands(); $("deploy-panel").classList.remove("hidden"); }
  function closeDeploy() { $("deploy-panel").classList.add("hidden"); }
  function openSystem() { closeSettings(); closeHistory(); closeCommands(); renderSystem(); $("system-panel").classList.remove("hidden"); }
  function closeSystem() { $("system-panel").classList.add("hidden"); }

  function setBuildStatus(msg, ok, err) {
    const el = $("build-status");
    if (!el) return;
    el.textContent = msg || "";
    el.className = "status" + (err ? " err" : ok ? " ok" : "");
  }

  // ---------------- BUILDER ----------------
  const BUILD_SYSTEM =
    "You are an expert front-end engineer. The user will describe an app or a web page to build. " +
    "Return ONLY one complete, standalone HTML file (all CSS and JavaScript inline, no external build steps) that implements the request. " +
    "No explanations, no markdown fences, and no text before or after the HTML. " +
    "It must work when opened directly as index.html, be mobile friendly, and have a polished dark UI unless the user asks otherwise.";

  function renderProject() {
    if (!lastProject) return;
    // Code view is always safe to fill (plain text). The preview iframe is only
    // loaded when the Builder panel opens — running old generated code at app
    // startup could hang the whole page if that code loops.
    $("build-code").textContent = lastProject.html.length > 40000
      ? lastProject.html.slice(0, 40000) + "\n… (view truncated — DOWNLOAD .HTML has the full file)"
      : lastProject.html;
  }

  async function buildProject(desc) {
    const clean = (desc || "").trim();
    if (!clean) return;
    if (!config.apiKey) {
      setBuildStatus("Building needs an AI API key — open Settings and add one.", false, true);
      openSettings();
      return;
    }
    openBuilder();
    const d = $("build-desc");
    if (d && !d.value) d.value = clean;
    setBuildStatus("GENERATING… hold on.");
    showResponse("Generating your app…");
    try {
      let html = await fetchAI([
        { role: "system", content: BUILD_SYSTEM },
        { role: "user", content: clean },
      ], 4000);
      html = stripFences(html);
      if (!/<html|<!doctype/i.test(html)) {
        html = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n" +
          "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n" +
          "<title>" + clean.slice(0, 50) + "</title>\n</head>\n<body>\n" + html + "\n</body>\n</html>";
      }
      lastProject = { name: slug(clean), html, ts: Date.now() };
      localStorage.setItem(STORAGE.project, JSON.stringify(lastProject));
      renderProject();
      try { $("build-frame").srcdoc = lastProject.html; } catch {}
      setBuildStatus("BUILD COMPLETE — " + lastProject.name + ".html (" + html.length + " bytes)", true);
      pushHistory("assistant", "Built project \"" + lastProject.name + ".html\" (" + html.length + " bytes). Preview, download, or post it from the Builder panel.", false);
      showResponse("Build complete: " + lastProject.name + ".html\n\nOpen the Builder panel to preview it, download the file, or post it to GitHub.");
      speak("Build complete.");
    } catch (e) {
      const msg = (e && e.message) || String(e);
      setBuildStatus("BUILD FAILED: " + msg, false, true);
      showResponse("Build failed: " + msg, false);
    }
  }

  function downloadProject() {
    if (!lastProject) { setBuildStatus("Nothing to download — build something first.", false, true); return; }
    const fname = lastProject.name + ".html";
    if (bridge && typeof bridge.saveFile === "function") {
      let r = "";
      try { r = bridge.saveFile(fname, b64encode(lastProject.html)); } catch (e) { r = "ERROR:" + e.message; }
      const ok = r && r.indexOf("SAVED") === 0;
      setBuildStatus(ok ? "SAVED to Downloads: " + fname : "Save failed: " + r, ok, !ok);
      return;
    }
    try {
      const blob = new Blob([lastProject.html], { type: "text/html" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBuildStatus("Downloaded " + fname, true);
    } catch (e) {
      setBuildStatus("Download failed: " + e.message, false, true);
    }
  }

  // ---------------- DEPLOY (GitHub) ----------------
  async function ghApi(path, method, body, token, upload) {
    const base = upload ? "https://uploads.github.com" : "https://api.github.com";
    const headers = {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
    };
    let payload;
    if (body instanceof Uint8Array) {
      payload = body;
      headers["Content-Type"] = "application/octet-stream";
    } else if (typeof body === "string") {
      payload = body;
      headers["Content-Type"] = "application/json";
    } else if (body !== null && body !== undefined) {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(base + path, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!res.ok) {
      const msg = (data && data.message) || text.slice(0, 200) || ("HTTP " + res.status);
      throw new Error(msg);
    }
    return data;
  }

  function readDeployForm() {
    try {
      config.ghToken = $("gh-token").value.trim();
      config.ghRepo = $("gh-repo").value.trim() || "jarvis-project";
      config.ghBranch = $("gh-branch").value.trim() || "main";
      saveConfig();
    } catch {}
    return config;
  }

  function ghStatus(msg, ok, link) {
    const st = $("gh-status");
    if (!st) return;
    if (link) {
      st.innerHTML = escapeHtml(msg) + ' — <a href="' + escapeHtml(link) + '" target="_blank" rel="noopener">' + escapeHtml(link) + "</a>";
      st.className = "status ok";
    } else {
      st.textContent = msg;
      st.className = "status" + (ok === true ? " ok" : ok === false ? " err" : "");
    }
  }

  async function collectProjectFiles() {
    const files = [];
    if (lastProject) {
      files.push({ path: "index.html", content: lastProject.html });
      files.push({
        path: "README.md",
        content: "# " + lastProject.name + "\n\nBuilt with J.A.R.V.I.S. on " +
          new Date(lastProject.ts).toLocaleString() + ".\n\nOpen `index.html` in a browser to run it.\n",
      });
      return files;
    }
    // No builder project: push this app's own files (only works when served over http)
    const map = [
      ["index.html", "jarvis/index.html"],
      ["style.css", "jarvis/style.css"],
      ["js/app.js", "jarvis/js/app.js"],
      ["manifest.json", "jarvis/manifest.json"],
    ];
    for (const [src, dest] of map) {
      try {
        const r = await fetch(src);
        if (r.ok) files.push({ path: dest, content: await r.text() });
      } catch {}
    }
    return files;
  }

  async function pushToGithub() {
    const cfg = readDeployForm();
    if (!cfg.ghToken) { ghStatus("Enter a GitHub token first.", false); return; }
    ghStatus("Collecting files…");
    try {
      const files = await collectProjectFiles();
      if (!files.length) {
        ghStatus("Nothing to push — build a project first (or serve this app over http).", false);
        return;
      }
      ghStatus("Connecting to GitHub…");
      const user = await ghApi("/user", "GET", null, cfg.ghToken);
      const owner = user.login;
      const repo = cfg.ghRepo;
      const branch = cfg.ghBranch;
      try {
        await ghApi("/user/repos", "POST", { name: repo, private: false, auto_init: false }, cfg.ghToken);
      } catch (e) {
        if (!/already exists|422/i.test(e.message || "")) throw e;
      }
      let pushed = 0;
      for (const f of files) {
        let sha;
        try {
          const existing = await ghApi(
            "/repos/" + owner + "/" + repo + "/contents/" + f.path + "?ref=" + encodeURIComponent(branch),
            "GET", null, cfg.ghToken
          );
          if (existing && existing.sha) sha = existing.sha;
        } catch {}
        await ghApi("/repos/" + owner + "/" + repo + "/contents/" + f.path, "PUT", {
          message: "Jarvis deploy: " + f.path,
          content: b64encode(f.content),
          sha,
          branch,
        }, cfg.ghToken);
        pushed++;
      }
      const link = "https://github.com/" + owner + "/" + repo;
      ghStatus("PUSHED " + pushed + " file(s)", true, link);
      showResponse("Project posted to GitHub:\n" + link);
      speak("Project posted to GitHub.");
      pushHistory("assistant", "Deployed " + pushed + " file(s) to " + link, false);
    } catch (e) {
      ghStatus("PUSH FAILED: " + ((e && e.message) || e), false);
    }
  }

  async function attachApk() {
    const cfg = readDeployForm();
    const file = $("apk-file").files && $("apk-file").files[0];
    if (!cfg.ghToken) { ghStatus("Enter a GitHub token first.", false); return; }
    if (!file) { ghStatus("Choose an .apk file first.", false); return; }
    ghStatus("Reading APK…");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const user = await ghApi("/user", "GET", null, cfg.ghToken);
      const owner = user.login;
      const repo = cfg.ghRepo;
      try {
        await ghApi("/user/repos", "POST", { name: repo, private: false, auto_init: true }, cfg.ghToken);
      } catch (e) {
        if (!/already exists|422/i.test(e.message || "")) throw e;
      }
      ghStatus("Creating release…");
      const tag = "v" + new Date().toISOString().slice(0, 10).replace(/-/g, "");
      let release;
      try {
        release = await ghApi("/repos/" + owner + "/" + repo + "/releases", "POST", {
          tag_name: tag, name: tag, body: "APK uploaded by J.A.R.V.I.S.",
        }, cfg.ghToken);
      } catch (e) {
        const rels = await ghApi("/repos/" + owner + "/" + repo + "/releases", "GET", null, cfg.ghToken);
        release = (Array.isArray(rels) ? rels : []).find((r) => r.tag_name === tag) ||
                  (Array.isArray(rels) ? rels[0] : null);
        if (!release) throw e;
      }
      ghStatus("Uploading APK…");
      const up = await ghApi(
        "/repos/" + owner + "/" + repo + "/releases/" + release.id +
        "/assets?name=" + encodeURIComponent(file.name),
        "POST", bytes, cfg.ghToken, true
      );
      const link = (up && up.browser_download_url) ||
        ("https://github.com/" + owner + "/" + repo + "/releases");
      ghStatus("APK ATTACHED", true, link);
      showResponse("APK attached to GitHub release:\n" + link);
      speak("A P K attached to release.");
      pushHistory("assistant", "Attached APK to release: " + link, false);
    } catch (e) {
      ghStatus("UPLOAD FAILED: " + ((e && e.message) || e), false);
    }
  }

  // ---------------- SYSTEM CONTROL (native) ----------------
  function findApp(q) {
    const s = (q || "").toLowerCase().trim();
    if (!s || !appList.length) return null;
    return appList.find((a) => (a.label || "").toLowerCase() === s) ||
           appList.find((a) => (a.label || "").toLowerCase().startsWith(s)) ||
           appList.find((a) => (a.label || "").toLowerCase().includes(s)) ||
           appList.find((a) => (a.pkg || "").toLowerCase().includes(s)) ||
           null;
  }

  function clearRamNow() {
    if (!bridge || typeof bridge.clearRam !== "function") {
      return "RAM control runs in the Android app (jarvis-android build).";
    }
    try {
      const r = JSON.parse(bridge.clearRam() || "{}");
      const freed = Math.max(0, (r.avail || 0) - (r.before || 0));
      const msg = "RAM cleared — " + (r.stopped || 0) + " app(s) stopped, " + fmtMB(freed) +
        " freed. Now " + fmtMB(r.avail) + " free of " + fmtMB(r.total) + ".";
      renderSystem();
      return msg;
    } catch (e) {
      return "RAM clear failed: " + e.message;
    }
  }

  function renderSystem() {
    const box = $("sys-apps");
    const ram = $("sys-ram-info");
    if (!box || !ram) return;
    if (!bridge || typeof bridge.listApps !== "function") {
      ram.textContent = "—";
      box.innerHTML = '<p class="empty">System control (open/close apps, clear RAM, safe uninstall) runs in the Android app — build it from jarvis-android/.</p>';
      return;
    }
    try {
      const info = JSON.parse(bridge.ramInfo() || "{}");
      ram.textContent = "RAM " + fmtMB(info.avail) + " free / " + fmtMB(info.total) + " total";
    } catch { ram.textContent = "RAM: —"; }

    if (!appList.length) {
      try { appList = JSON.parse(bridge.listApps() || "[]"); } catch { appList = []; }
    }
    if (!appList.length) {
      box.innerHTML = '<p class="empty">No apps found.</p>';
      return;
    }
    box.innerHTML = appList.map((a) =>
      '<div class="sys-app-row">' +
        '<div class="sys-app-name"><b>' + escapeHtml(a.label) + "</b><span>" + escapeHtml(a.pkg) + "</span></div>" +
        '<button class="sys-btn" data-act="open" data-q="' + escapeHtml(a.label) + '">OPEN</button>' +
        '<button class="sys-btn" data-act="close" data-q="' + escapeHtml(a.label) + '">CLOSE</button>' +
        '<button class="sys-btn danger" data-act="del" data-q="' + escapeHtml(a.label) + '">DELETE</button>' +
      "</div>"
    ).join("");
    box.querySelectorAll(".sys-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        const q = btn.dataset.q;
        if (act === "open") {
          const r = bridge.openApp(q);
          if (r === "APP_NOT_FOUND") showResponse('Couldn\'t find an app named "' + q + '".');
          else if (r && r.indexOf("OPENED") === 0) { showResponse("Opening " + r.slice(7) + "…"); speak("Opening " + r.slice(7) + "."); }
          else showResponse("Open failed: " + r);
        } else if (act === "close") {
          const r = bridge.closeApp(q);
          if (r === "APP_NOT_FOUND") showResponse('Couldn\'t find an app named "' + q + '".');
          else if (r && r.indexOf("CLOSED") === 0) showResponse("Stopped background processes of " + r.slice(7) + ".");
          else showResponse("Close failed: " + r);
        } else if (act === "del") {
          showConfirm('Safely delete "' + q + '"? The system uninstall dialog will ask you to confirm.', () => {
            const r = bridge.uninstallApp(q);
            if (r === "APP_NOT_FOUND") showResponse('Couldn\'t find "' + q + '".');
            else if (r && r.indexOf("UNINSTALL") === 0) showResponse("Confirm the system uninstall dialog for " + r.slice(10) + ".");
            else showResponse("Uninstall failed: " + r);
          });
        }
      });
    });
  }

  // ---------- EVENTS ----------
  function bindEvents() {
    // Mic buttons (arc-reactor + input bar): tap = speak, tap again = stop
    wireMicButton(mic);
    wireMicButton(inputMic);

    // Clicking the core focuses the easy input bar
    ringCore.addEventListener("click", focusInputBar);
    ringCore.style.cursor = "pointer";
    ringCore.title = "Click to type a message";

    // Persistent input bar (easy typing)
    inputForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = textInput.value.trim();
      if (!v) return;
      textInput.value = "";
      handleUserInput(v);
    });

    // Settings
    $("btn-settings").addEventListener("click", openSettings);
    $("settings-close").addEventListener("click", closeSettings);
    $("settings-save").addEventListener("click", () => {
      readSettingsForm();
      if (bridge && typeof bridge.saveAiConfig === "function") {
        try {
          bridge.saveAiConfig(JSON.stringify({
            apiKey: config.apiKey,
            model: config.model,
            provider: config.provider,
            baseUrl: config.baseUrl,
          }));
        } catch {}
      }
      if (bridge && typeof bridge.saveWake === "function") {
        try { bridge.saveWake(config.wakeEnabled !== false); } catch {}
      }
      if (bridge && typeof bridge.saveWakePhrase === "function") {
        try { bridge.saveWakePhrase(config.wakePhrase || "Jarvis"); } catch {}
      }
      $("settings-status").textContent = "Settings saved.";
      $("settings-status").className = "status ok";
      setTimeout(() => { $("settings-status").textContent = ""; }, 2500);
      showResponse("Configuration saved. Systems ready.");
    });
    $("settings-clear").addEventListener("click", () => {
      showConfirm("Clear all conversation history?", () => {
        clearHistory();
        $("settings-status").textContent = "History cleared.";
        $("settings-status").className = "status ok";
      });
    });

    // History
    $("btn-history").addEventListener("click", openHistory);
    $("history-close").addEventListener("click", closeHistory);
    $("history-clear").addEventListener("click", () => {
      showConfirm("Clear all conversation history?", () => clearHistory());
    });

    // Command list
    $("btn-commands").addEventListener("click", openCommands);
    $("commands-close").addEventListener("click", closeCommands);

    // AI provider auto-fill: choosing a provider or pasting a key
    // fills in the base URL + default model automatically.
    $("ai-provider").addEventListener("change", () => {
      applyProviderDefaults($("ai-provider").value);
      $("settings-status").textContent = "";
    });
    $("ai-key").addEventListener("input", () => {
      const key = $("ai-key").value.trim();
      const det = detectProvider(key);
      const sel = $("ai-provider");
      if (det && det !== sel.value && PROVIDERS[det]) {
        sel.value = det;
        applyProviderDefaults(det);
        $("settings-status").textContent =
          "Detected " + PROVIDERS[det].name + " — base URL and model auto-filled.";
      } else if (key) {
        const baseEl = $("ai-base");
        if (!baseEl.value.trim() || !$("ai-model").value.trim()) applyProviderDefaults(sel.value);
      }
    });

    // Builder
    $("builder-close").addEventListener("click", closeBuilder);
    $("build-go").addEventListener("click", () => {
      const v = $("build-desc").value.trim();
      if (!v) { setBuildStatus("Describe what you want first.", false, true); return; }
      pushHistory("user", "build: " + v, false);
      buildProject(v);
    });
    $("build-preview-toggle").addEventListener("click", () => {
      const pv = $("build-preview");
      pv.hidden = !pv.hidden;
      $("build-preview-toggle").textContent = pv.hidden ? "SHOW PREVIEW" : "HIDE PREVIEW";
      // Unload the iframe while hidden so a looping preview can't freeze the page.
      try {
        $("build-frame").srcdoc = pv.hidden ? "about:blank" : (lastProject ? lastProject.html : "about:blank");
      } catch {}
    });
    $("build-download").addEventListener("click", downloadProject);
    $("build-to-deploy").addEventListener("click", () => { closeBuilder(); openDeploy(); });

    // Deploy
    $("deploy-close").addEventListener("click", closeDeploy);
    $("gh-push").addEventListener("click", pushToGithub);
    $("gh-release").addEventListener("click", attachApk);

    // System control
    $("system-close").addEventListener("click", closeSystem);
    $("sys-clear-ram").addEventListener("click", () => {
      const msg = clearRamNow();
      showResponse(msg);
      pushHistory("assistant", msg, false);
      speak("Ram cleared.");
    });
    $("sys-refresh").addEventListener("click", renderSystem);

    // Credits pop-up (close with OK)
    $("credits-ok").addEventListener("click", () => {
      $("credits-overlay").hidden = true;
    });

    // Denied overlay
    $("denied-ok").addEventListener("click", hideDeniedOverlay);
    deniedOverlay.addEventListener("click", (e) => { if (e.target === deniedOverlay) hideDeniedOverlay(); });

    // Modal
    $("modal-close").addEventListener("click", closeModal);
    $("tool-modal").addEventListener("click", (e) => { if (e.target === $("tool-modal")) closeModal(); });

    // Tool buttons
    document.querySelectorAll(".tool[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => handleTool(btn.dataset.tool));
    });

    // Close panels when clicking backdrop (the panel itself is the backdrop)
    settingsPanel.addEventListener("click", (e) => { if (e.target === settingsPanel) closeSettings(); });
    historyPanel.addEventListener("click", (e) => { if (e.target === historyPanel) closeHistory(); });

    // Keyboard: Enter in modals handled per-modal; global Escape closes
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal();
        closeSettings();
        closeHistory();
        closeCommands();
        closeBuilder();
        closeDeploy();
        closeSystem();
        hideDeniedOverlay();
      }
    });

    // Make panels start hidden
    settingsPanel.classList.add("hidden");
    historyPanel.classList.add("hidden");
  }

  // ---------- START ----------
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
