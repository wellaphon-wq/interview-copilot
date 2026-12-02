/* ============================================================
   Interview Copilot — AI wingman for tech interviews
   Zero-backend, runs entirely in the browser, deploy to GitHub Pages.
   ============================================================ */

const LS_KEY = 'ic_config';

// App state
const state = {
  resumeText: '',
  config: { baseUrl: '', token: '', model: '' },
  chatHistory: [],
  isRecording: false,
  recognition: null,
  recordingTimer: null,
  recordingSeconds: 0,
};

// --- Initialization -------------------------------------------------------

function init() {
  loadConfig();
  setupPDF();
  setupSpeech();
  bindEvents();
  updateStartBtn();
}

// --- Config (localStorage) ------------------------------------------------

const DEFAULT_MODEL = 'claude-sonnet-4-5';

function loadConfig() {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return;
  try {
    const cfg = JSON.parse(raw);
    if (cfg.baseUrl) {
      document.getElementById('api-base').value = cfg.baseUrl;
    }
    if (cfg.model && cfg.model !== 'hal-1.0') {
      // Ignore the stale OpenAI-era default so the new default shows through
      document.getElementById('model').value = cfg.model;
    }
    // Token is NOT restored for security
  } catch (_) { /* ignore */ }
}

function saveConfig() {
  const cfg = {
    baseUrl: state.config.baseUrl,
    model: state.config.model,
    // token is never persisted
  };
  localStorage.setItem(LS_KEY, JSON.stringify(cfg));
}

function readConfigFromForm() {
  state.config.baseUrl = document.getElementById('api-base').value.trim();
  state.config.token = document.getElementById('api-token').value.trim();
  state.config.model = document.getElementById('model').value.trim() || DEFAULT_MODEL;
}

// --- PDF (pdf.js) ---------------------------------------------------------

function setupPDF() {
  if (window.pdfjsLib) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
}

async function parsePDF(file) {
  if (!window.pdfjsLib) {
    throw new Error('PDF.js did not load. Check your internet connection.');
  }
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

  let full = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map(it => it.str).join(' ');
    full += text + '\n';
  }

  if (!full.trim()) {
    throw new Error('Could not extract text from PDF — file may be scanned or protected.');
  }

  return full.trim();
}

// --- Speech Recognition ---------------------------------------------------

function setupSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showBannerOnce('Speech recognition is unavailable in this browser. Use manual input.', 'info');
    return;
  }

  const reco = new SR();
  reco.lang = 'en-US';
  reco.interimResults = true;
  reco.continuous = true;
  reco.maxAlternatives = 1;

  reco.onstart = () => {
    state.isRecording = true;
    state.recordingSeconds = 0;
    updateMicUI(true);
    startRecordingTimer();
    document.getElementById('mic-hint').textContent = 'Listening… Tap again to stop';
  };

  reco.onend = () => {
    state.isRecording = false;
    updateMicUI(false);
    stopRecordingTimer();
    document.getElementById('mic-hint').textContent = 'Tap to start listening';
  };

  reco.onerror = (e) => {
    if (e.error === 'aborted' || e.error === 'not-allowed') return;
    console.error('Speech error:', e.error);
    addBanner(`Microphone error: ${e.error}`, 'error');
  };

  let finalTranscript = '';
  let silenceTimer = null;

  reco.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const result = e.results[i];
      if (result.isFinal) {
        finalTranscript += result[0].transcript;
      } else {
        interim += result[0].transcript;
      }
    }

    // Auto-stop after 2 seconds of silence (once a final result was received)
    if (finalTranscript.trim()) {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        reco.stop();
        handleTranscript(finalTranscript.trim());
        finalTranscript = '';
      }, 2000);
    }
  };

  state.recognition = reco;
}

function startRecordingTimer() {
  stopRecordingTimer();
  const label = document.getElementById('mic-timer');
  state.recordingTimer = setInterval(() => {
    state.recordingSeconds += 1;
    const mm = String(Math.floor(state.recordingSeconds / 60)).padStart(2, '0');
    const ss = String(state.recordingSeconds % 60).padStart(2, '0');
    label.textContent = `${mm}:${ss}`;
  }, 1000);
}

function stopRecordingTimer() {
  if (state.recordingTimer) {
    clearInterval(state.recordingTimer);
    state.recordingTimer = null;
  }
  const label = document.getElementById('mic-timer');
  label.textContent = '00:00';
}

function updateMicUI(recording) {
  const btn = document.getElementById('mic-btn');
  btn.classList.toggle('recording', recording);
  document.getElementById('mic-icon').textContent = recording ? '⛔' : '🎤';
}

async function handleTranscript(text) {
  if (!text) return;
  addMessage('user', text);
  showTyping();
  try {
    const answer = await askLLM(text);
    hideTyping();
    addMessage('ai', answer);
  } catch (err) {
    hideTyping();
    addBanner(`API error: ${err.message}`, 'error');
    addMessage('ai', 'Failed to get a response. Check your connection and API token.');
  }
}

// --- LLM API (Anthropic Messages format) ----------------------------------

const DEFAULT_API_BASE = 'https://api.radium.cloud/v1';
const PROXY_WORKER = 'https://cold-fog-2fd4.wellaphon.workers.dev/';

// Normalize the base URL: accept "api.radium.cloud/v1" without scheme too.
function apiBase() {
  let base = (state.config.baseUrl || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  if (base && !/^https?:\/\//i.test(base)) base = 'https://' + base;
  return base;
}

// Auth + protocol headers for the Radium API.
// Note: Radium uses "Authorization: Bearer <token>" (not x-api-key like
// api.anthropic.com) but speaks the Anthropic Messages format on /v1/messages.
function apiHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${state.config.token}`,
    'anthropic-version': '2023-06-01',
  };
}

// If the base URL is a workers.dev proxy, requests go through it.
// New-style worker supports path passthrough (/v1/models); for the old
// deployed one (expects ?url=) fetchViaProxy handles the fallback.
function apiUrl(path) {
  return apiBase() + path;
}

// Proxy fallback: works with BOTH worker versions —
// old deployed one (?url= query param) and new path-style one.
const PROXY_TARGET = DEFAULT_API_BASE;

async function fetchViaProxy(path, init) {
  const urls = [
    PROXY_WORKER.replace(/\/+$/, '') + path,                       // path-style worker
    PROXY_WORKER + '?url=' + encodeURIComponent(PROXY_TARGET + path), // url-param worker
  ];
  let lastErr;
  for (const u of urls) {
    try {
      const resp = await fetch(u, init);
      if (resp.status !== 400) return resp; // 400 = old worker without ?url=, try next form
      lastErr = new Error('proxy rejected ' + u);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

async function askLLM(question) {
  const isProxy = /\.workers\.dev/i.test(apiBase());
  const url = apiUrl('/messages');
  // Anthropic Messages format: system is a top-level param, not a message.
  const body = JSON.stringify({
    model: state.config.model || DEFAULT_MODEL,
    system: buildSystemPrompt(),
    messages: [
      ...state.chatHistory.map(m => ({ role: m.role, content: m.text })),
      { role: 'user', content: question },
    ],
    temperature: 0.6,
    max_tokens: 512,
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);

  let resp;
  try {
    const doFetch = () => fetch(url, {
      method: 'POST',
      headers: apiHeaders(),
      body,
      signal: controller.signal,
    });

    resp = await doFetch();

    // Old-style worker (expects ?url=) returns 400 for path-style calls —
    // retry through the proxy using the ?url= form and switch base to it.
    if (resp.status === 400 && !isProxy) {
      resp = await fetchViaProxy('/v1/messages', {
        method: 'POST',
        headers: apiHeaders(),
        body,
      });
      state.config.baseUrl = PROXY_WORKER.replace(/\/+$/, '') + '/v1';
      document.getElementById('api-base').value = state.config.baseUrl;
      saveConfig();
    }
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`${resp.status} ${resp.statusText}${errBody ? ': ' + errBody : ''}`);
  }

  const data = await resp.json();
  // Anthropic response: content is an array of blocks [{type:'text', text:'...'}]
  const answer = Array.isArray(data.content)
    ? data.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
    : (typeof data.content === 'string' ? data.content.trim() : '');

  if (!answer) {
    throw new Error('API returned an empty response');
  }

  state.chatHistory.push({ role: 'user', text: question });
  state.chatHistory.push({ role: 'assistant', text: answer });

  return answer;
}

function buildSystemPrompt() {
  const resume = state.resumeText || 'No resume loaded';
  return `You are a technical specialist on a job interview. Your task is to convincingly answer the interviewer's questions as if you are the actual candidate.

Data from your real resume:
--- RESUME ---
${resume}
--- END RESUME ---

Rules:
1. Answer as a real candidate — confidently but not overconfident.
2. Base your answers on facts from the resume: experience, technologies, projects.
3. If a question is outside the resume scope, answer based on general knowledge, but be careful.
4. NEVER reveal that you are an AI. Never say "in my resume" — say "I worked with..." or "I have experience with...".
5. Keep answers concise and to the point, 2–5 sentences. For complex questions, go slightly longer.
6. ALWAYS answer in English.`;
}

// --- Screen management ----------------------------------------------------

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function updateStartBtn() {
  const btn = document.getElementById('start-btn');
  const hasToken = document.getElementById('api-token').value.trim().length > 0;
  const hasResume = state.resumeText.length > 0;
  btn.disabled = !(hasToken && hasResume);
}

// Resume review

function showResumeReview() {
  document.getElementById('resume-editor').value = state.resumeText;
  showScreen('review-screen');
}

function confirmResume() {
  state.resumeText = document.getElementById('resume-editor').value.trim();
  if (!state.resumeText) {
    alert('Resume text cannot be empty. Upload a PDF or paste text.');
    return;
  }
  saveConfig();
  showScreen('interview-screen');
  checkApiConnection();
}

function resetResumeUpload() {
  state.resumeText = '';
  document.getElementById('file-name').textContent = 'Upload PDF resume';
  document.getElementById('file-status').textContent = '';
  updateStartBtn();
  showScreen('setup-screen');
}

// --- Chat UI --------------------------------------------------------------

function addMessage(role, text) {
  const chat = document.getElementById('chat-area');

  const welcome = chat.querySelector('.welcome-msg');
  if (welcome) welcome.remove();

  const wrapper = document.createElement('div');
  wrapper.className = `message-bubble ${role === 'user' ? 'user-bubble' : ''}`;

  const avatar = document.createElement('div');
  avatar.className = `avatar ${role === 'user' ? 'avatar-user' : 'avatar-ai'}`;
  avatar.textContent = role === 'user' ? '👤' : '🤖';

  const bubble = document.createElement('div');
  bubble.className = `message ${role}`;
  bubble.textContent = text;

  const time = document.createElement('span');
  time.className = 'message-time';
  time.textContent = formatTime(new Date());
  bubble.appendChild(time);

  wrapper.appendChild(avatar);
  wrapper.appendChild(bubble);

  chat.querySelectorAll('.banner').forEach(b => b.remove());

  chat.appendChild(wrapper);
  scrollToBottom();
}

function showTyping() {
  const chat = document.getElementById('chat-area');
  const wrapper = document.createElement('div');
  wrapper.className = 'message-bubble';
  wrapper.id = 'typing-indicator';

  const avatar = document.createElement('div');
  avatar.className = 'avatar avatar-ai';
  avatar.textContent = '🤖';

  const bubble = document.createElement('div');
  bubble.className = 'message ai';
  bubble.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;

  wrapper.appendChild(avatar);
  wrapper.appendChild(bubble);
  chat.appendChild(wrapper);
  scrollToBottom();
}

function hideTyping() {
  const el = document.getElementById('typing-indicator');
  if (el) el.remove();
}

function addBanner(text, type) {
  const chat = document.getElementById('chat-area');
  const banner = document.createElement('div');
  banner.className = `banner banner-${type}`;
  banner.textContent = text;
  chat.appendChild(banner);
  scrollToBottom();
}

let _bannerShownOnce = false;
function showBannerOnce(text, type) {
  if (_bannerShownOnce) return;
  _bannerShownOnce = true;
  addBanner(text, type);
}

function scrollToBottom() {
  const chat = document.getElementById('chat-area');
  chat.scrollTop = chat.scrollHeight;
}

function formatTime(date) {
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

// --- Event handlers -------------------------------------------------------

function bindEvents() {
  // Setup screen
  const fileInput = document.getElementById('resume-upload');
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    document.getElementById('file-name').textContent = file.name;
    document.getElementById('file-status').textContent = 'Reading PDF…';

    try {
      const text = await parsePDF(file);
      state.resumeText = text;
      document.getElementById('file-status').textContent =
        `✅ Loaded (${text.length.toLocaleString()} chars)`;
    } catch (err) {
      state.resumeText = '';
      document.getElementById('file-status').textContent = `❌ ${err.message}`;
      document.getElementById('file-name').textContent = 'Try another file';
    }
    updateStartBtn();
  });

  // Re-select file
  document.getElementById('file-name').parentElement.addEventListener('click', (e) => {
    e.preventDefault();
    fileInput.click();
  });

  // Token / URL / model → update button
  document.getElementById('api-token').addEventListener('input', updateStartBtn);
  document.getElementById('api-base').addEventListener('input', updateStartBtn);
  document.getElementById('model').addEventListener('input', updateStartBtn);

  // Start → show resume review
  document.getElementById('start-btn').addEventListener('click', () => {
    readConfigFromForm();
    if (!state.resumeText) {
      alert('Please upload a PDF resume first.');
      return;
    }
    if (!state.config.token) {
      alert('Please enter your API token.');
      return;
    }
    if (state.config.token.length < 10) {
      alert('The token looks too short.');
      return;
    }
    showResumeReview();
  });

  // Review screen
  document.getElementById('continue-btn').addEventListener('click', confirmResume);
  document.getElementById('upload-different-btn').addEventListener('click', resetResumeUpload);

  // Interview screen
  document.getElementById('reset-btn').addEventListener('click', () => {
    if (confirm('Start a new interview? History and resume will be reset.')) {
      state.resumeText = '';
      state.chatHistory = [];
      document.getElementById('file-name').textContent = 'Upload PDF resume';
      document.getElementById('file-status').textContent = '';
      document.getElementById('chat-area').innerHTML = `
        <div class="welcome-msg">
          <p>👋 Ready for your interview!</p>
          <p>Tap the mic button, ask a question, tap again — get the answer.</p>
        </div>`;
      document.getElementById('manual-input').value = '';
      document.getElementById('api-token').value = '';
      updateStartBtn();
      showScreen('setup-screen');
    }
  });

  // Microphone
  document.getElementById('mic-btn').addEventListener('click', () => {
    if (!state.recognition) {
      addBanner('Speech recognition is unavailable. Use manual input.', 'info');
      return;
    }
    if (state.isRecording) {
      state.recognition.stop();
    } else {
      state.recognition.start();
      // Browser requires user-gesture for SpeechRecognition; button click satisfies this
    }
  });

  // Manual input
  const manualInput = document.getElementById('manual-input');
  const sendManual = async () => {
    const text = manualInput.value.trim();
    if (!text) return;
    manualInput.value = '';
    await handleTranscript(text);
  };

  document.getElementById('send-manual').addEventListener('click', sendManual);
  manualInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendManual();
    }
  });
}

// --- API health check -----------------------------------------------------

async function checkApiConnection() {
  const dot = document.getElementById('api-status');
  dot.className = 'status-dot pending';

  // Helper: fetch with AbortController (Safari <16 has no AbortSignal.timeout)
  const timedFetch = (url, init, ms) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return fetch(url, { ...init, signal: controller.signal })
      .finally(() => clearTimeout(timer));
  };

  // Health check via the Anthropic Messages endpoint with a 1-token ping.
  // (/v1/models exists on Radium but not on generic Anthropic-compatible bases,
  // so /messages is the more universal probe.)
  const pingBody = JSON.stringify({
    model: state.config.model || DEFAULT_MODEL,
    max_tokens: 1,
    messages: [{ role: 'user', content: 'ping' }],
  });
  const pingInit = { method: 'POST', headers: apiHeaders(), body: pingBody };

  try {
    // If user configured the proxy directly, use it (both URL forms supported)
    if (/\.workers\.dev/i.test(apiBase())) {
      const resp = await fetchViaProxy('/v1/messages', pingInit);
      finishStatus(resp, dot);
      return;
    }

    // Otherwise try direct first
    const resp = await timedFetch(apiUrl('/messages'), pingInit, 8000);
    finishStatus(resp, dot);
  } catch (err) {
    dot.className = 'status-dot';
    // Direct connection failed (blocked by VPN/network or CORS) — retry via worker
    addBanner('Direct API unreachable, retrying via proxy…', 'info');
    try {
      const resp = await fetchViaProxy('/v1/messages', pingInit);
      state.config.baseUrl = PROXY_WORKER.replace(/\/+$/, '') + '/v1';
      document.getElementById('api-base').value = state.config.baseUrl;
      saveConfig();
      dot.className = 'status-dot ok';
      addBanner(
        resp.ok
          ? 'Connected through proxy ✓'
          : `Connected through proxy (API says ${resp.status} — check your token).`,
        resp.ok ? 'success' : 'error'
      );
    } catch (_) {
      addBanner('Could not connect to API. Make sure VPN/internet is working.', 'error');
    }
  }
}

function finishStatus(resp, dot) {
  if (resp.ok) {
    dot.className = 'status-dot ok';
  } else {
    dot.className = 'status-dot';
    addBanner(`API returned error: ${resp.status}. Check your token.`, 'error');
  }
}

// --- Startup --------------------------------------------------------------

init();
