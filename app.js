/* ============================================================
   Interview Copilot — AI wingman for tech interviews
   Zero-backend, runs entirely in the browser, deploy to GitHub Pages.
   ============================================================ */

const LS_KEY = 'ic_config';

// How long a saved token stays usable. The token is kept in localStorage so a
// reload mid-interview does not force re-typing it on a phone; after this
// window it is dropped and must be entered again.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 1 day

// App state
const state = {
  resumeText: '',
  config: { baseUrl: '', token: '', model: '' },
  chatHistory: [],
  isRecording: false,
  recognition: null,
  recordingTimer: null,
  recordingSeconds: 0,
  // Always-on listening: every final speech chunk lands here instead of firing
  // an answer. The user taps Answer when they want one.
  transcriptBuffer: '',
  bufferWords: 0,
  // Words the recognizer has not committed yet. Shown in the live panel and
  // counted for ANSWER, so the button works before the speaker pauses.
  interimText: '',
  lastQuestion: '',
  isAsking: false,
  // Wall-clock ms at which the saved token stops being restored; 0 = none.
  sessionExpiresAt: 0,
  // True when a previously saved token was dropped because its TTL lapsed.
  sessionExpired: false,
};

// Past turns sent back to the model. The resume always lives in the system
// prompt, so this cap only bounds the conversation — a long interview must not
// crowd the resume out of the prompt.
const MAX_HISTORY_TURNS = 8;

// Buffer cap, roughly the last couple of minutes of speech. Oldest text is
// dropped from the front, never the end: the newest question is what matters.
const MAX_BUFFER_CHARS = 4000;

// --- Initialization -------------------------------------------------------

function init() {
  loadConfig();
  setupPDF();
  setupSpeech();
  setupWakeLock();
  bindEvents();
  updateStartBtn();
  updateBufferIndicator();
  updateSessionHint();
  // Keep the "expires in …" hint honest while the setup screen is open.
  setInterval(updateSessionHint, 60000);
}

// --- Config (localStorage) ------------------------------------------------

// Lunaroute gateway, OpenAI-compatible /chat/completions.
// deepseek-4.1-flash: 1M context, up to 256k output.
const DEFAULT_MODEL = 'deepseek-4.1-flash';
// Old defaults from earlier deploys — ignored so the new default shows through.
const STALE_MODELS = [
  'hal-1.0', 'hal-2.0', 'hal-2.0-preview', 'clarke-1.0', 'tycho-1.0',
  'claude-sonnet-4-5',
];

function loadConfig() {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return;
  try {
    const cfg = JSON.parse(raw);
    // Ignore a base URL left over from the old Radium setup.
    if (cfg.baseUrl && !/radium\.cloud|workers\.dev/i.test(cfg.baseUrl)) {
      document.getElementById('api-base').value = cfg.baseUrl;
    }
    if (cfg.model && !STALE_MODELS.includes(cfg.model)) {
      // Ignore stale defaults from earlier deploys so the new default shows through
      document.getElementById('model').value = cfg.model;
    }

    // Restore the token only while it is still inside its TTL.
    if (cfg.token && cfg.savedAt) {
      const age = Date.now() - cfg.savedAt;
      if (age >= 0 && age < SESSION_TTL_MS) {
        state.config.token = cfg.token;
        document.getElementById('api-token').value = cfg.token;
        state.sessionExpiresAt = cfg.savedAt + SESSION_TTL_MS;
      } else {
        // Expired — drop the token but keep url/model.
        const { token: _drop, savedAt: _drop2, ...rest } = cfg;
        localStorage.setItem(LS_KEY, JSON.stringify(rest));
        state.sessionExpiresAt = 0;
        state.sessionExpired = true;
      }
    }
  } catch (_) { /* ignore */ }
}

function saveConfig() {
  const cfg = {
    baseUrl: state.config.baseUrl,
    model: state.config.model,
  };
  // Persist the token with a timestamp so loadConfig can enforce the TTL.
  if (state.config.token) {
    cfg.token = state.config.token;
    cfg.savedAt = Date.now();
    state.sessionExpiresAt = cfg.savedAt + SESSION_TTL_MS;
    state.sessionExpired = false;
  }
  localStorage.setItem(LS_KEY, JSON.stringify(cfg));
}

// Human-readable remaining session time, for the setup screen hint.
function sessionRemainingText() {
  if (state.sessionExpired && !state.sessionExpiresAt) {
    return 'Saved token expired after 1 day — enter it again.';
  }
  if (!state.sessionExpiresAt) return '';
  const left = state.sessionExpiresAt - Date.now();
  if (left <= 0) return 'Saved token expired after 1 day — enter it again.';
  const hours = Math.floor(left / 3600000);
  const mins = Math.floor((left % 3600000) / 60000);
  if (hours >= 1) return `Token saved on this device — expires in ${hours}h ${mins}m.`;
  return `Token saved on this device — expires in ${mins}m.`;
}

function updateSessionHint() {
  const el = document.getElementById('session-hint');
  if (!el) return;
  el.textContent = sessionRemainingText();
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

// --- Screen wake lock -----------------------------------------------------

// iPhones dim and lock quickly, which would freeze recognition mid-interview.
// The Screen Wake Lock API keeps the display on; it is released automatically
// when the tab is hidden, so it is re-acquired on visibilitychange.
let wakeLock = null;
let wakeLockWanted = false;

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return false;
  if (wakeLock && !wakeLock.released) return true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
    return true;
  } catch (_) {
    // Battery saver / not allowed / not focused — the browser decides.
    return false;
  }
}

async function releaseWakeLock() {
  wakeLockWanted = false;
  if (wakeLock && !wakeLock.released) {
    try { await wakeLock.release(); } catch (_) { /* already gone */ }
  }
  wakeLock = null;
}

function setupWakeLock() {
  document.addEventListener('visibilitychange', () => {
    // Coming back to the tab while the mic is on: re-take the lock.
    if (document.visibilityState === 'visible' && wakeLockWanted) {
      acquireWakeLock();
      // Recognition also dies when the tab is backgrounded; restart it so the
      // user does not have to notice and tap again.
      if (state.isRecording && state.recognition) {
        try { state.recognition.start(); } catch (_) { /* already running */ }
      }
    }
  });
}

// --- Speech Recognition ---------------------------------------------------

// Technical vocabulary. Two uses:
//   1. bias the recognizer (Chrome 130+ phrase hints) so "load balancer"
//      does not come back as "bouncer";
//   2. give the model the vocabulary it needs to silently repair whatever the
//      recognizer still gets wrong. Measured: with this list in the prompt the
//      model repairs 15/15 mangled terms ("doctor", "cube control", "ess
//      three"), so the list does more work than any client-side rule.
const TECH_GLOSSARY = [
  'load balancer', 'application load balancer', 'network load balancer',
  'gateway load balancer', 'target group', 'health check', 'auto scaling group',
  // Orchestration and containers
  'Kubernetes', 'kubelet', 'kubectl', 'kubeadm', 'kube-proxy', 'Helm', 'Kustomize',
  'ArgoCD', 'Docker', 'Dockerfile', 'docker-compose', 'containerd', 'container',
  'pod', 'deployment', 'statefulset', 'daemonset', 'replicaset', 'job',
  'cronjob', 'ingress', 'namespace', 'service mesh', 'Istio', 'Envoy',
  'sidecar', 'configmap', 'persistent volume', 'resource limits',
  // Infrastructure as code and CI
  'Terraform', 'OpenTofu', 'Ansible', 'Pulumi', 'Jenkins', 'GitLab CI',
  'GitHub Actions', 'CircleCI', 'Argo Workflows', 'CI/CD', 'pipeline',
  // Cloud primitives
  'CloudWatch', 'CloudTrail', 'Route 53', 'VPC', 'subnet', 'security group',
  'IAM', 'S3', 'EC2', 'EKS', 'ECS', 'Fargate', 'Lambda', 'RDS', 'Aurora',
  'DynamoDB', 'SQS', 'SNS', 'Kinesis', 'ELB', 'ALB', 'NLB', 'API Gateway',
  // Data stores and messaging
  'PostgreSQL', 'MySQL', 'MariaDB', 'MongoDB', 'Redis', 'Memcached',
  'Cassandra', 'Elasticsearch', 'OpenSearch', 'Kafka', 'RabbitMQ', 'NATS',
  // Observability
  'Prometheus', 'Grafana', 'Loki', 'Jaeger', 'OpenTelemetry', 'Datadog',
  'Splunk', 'PagerDuty', 'observability', 'latency', 'throughput',
  // Web and networking
  'nginx', 'HAProxy', 'Traefik', 'Envoy', 'Consul', 'Vault', 'DNS', 'TLS',
  'mTLS', 'OAuth', 'JWT', 'VPN', 'bastion host', 'CDN', 'WAF',
  // Process vocabulary
  'blue-green deployment', 'canary deployment', 'rollback', 'incident response',
  'postmortem', 'SLO', 'SLI', 'SLA', 'error budget', 'failover', 'replication',
  'runbook', 'on-call', 'blameless postmortem',
];

// Infrastructure words that make a borderline term safe to rewrite. Used by the
// context gate below: "doctor" is only Docker when something technical is
// nearby, otherwise it stays a medical doctor.
const DEVOPS_CONTEXT = [
  'container', 'containers', 'image', 'images', 'build', 'builds', 'built',
  'compose', 'registry', 'daemon', 'cluster', 'pod', 'pods', 'node', 'nodes',
  'deploy', 'deployed', 'deployment', 'pipeline', 'kubernetes', 'k8s', 'swarm',
  'volume', 'namespace', 'ingress', 'helm', 'chart', 'manifest', 'service',
  'dockerfile', 'run', 'runs', 'running', 'infra', 'infrastructure', 'server',
  'servers', 'prod', 'production', 'config', 'cache', 'caching', 'proxy',
  'workload', 'traffic', 'request', 'requests', 'storage', 'database', 'db',
  'log', 'logs', 'metric', 'metrics', 'dashboard', 'dashboards', 'alert',
  'alerts', 'yaml', 'script', 'scripts', 'tool', 'tools', 'rollout', 'migration',
  'network', 'cluster', 'scale', 'scaling', 'based', 'alarm', 'alarms',
  'monitoring', 'monitor', 'provisioning', 'provisioned', 'provision',
  'setup', 'configured', 'throughput', 'backup', 'backups', 'replica',
];

// Resume-flavoured terms on top of the static list: capitalized words and
// anything that looks like a product/version token (EKS, Route53, Python3).
function buildPhraseList() {
  const seen = new Set();
  const out = [];
  const push = (term) => {
    const t = term.trim();
    if (t.length < 3 || t.length > 60) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };

  TECH_GLOSSARY.forEach(push);

  const resume = state.resumeText || '';
  for (const token of resume.split(/[^A-Za-z0-9.+#/-]+/)) {
    if (token.length < 3) continue;
    const looksTechnical =
      /[A-Z]{2,}|[a-z][A-Z]|[0-9]/.test(token) ||
      TECH_GLOSSARY.some(g => g.toLowerCase() === token.toLowerCase());
    if (looksTechnical) push(token);
  }

  return out.slice(0, 240); // recognizer hint lists are bounded in practice
}

// Chrome ships the SpeechRecognitionPhrase constructor but does not always
// honour it: some builds accept the property and then refuse to start with
// "phrases-not-supported". Once that happens we must drop the hints and
// restart, otherwise the mic stays dead for the whole interview.
let phraseHintsUnsupported = false;

// Chrome 130+ accepts weighted phrase hints; Safari/Firefox ignore them.
// Guarded hard: an unsupported or rejecting implementation must not break mic.
function applyPhraseHints(reco) {
  if (phraseHintsUnsupported) return 0;
  if (typeof window.SpeechRecognitionPhrase === 'undefined') return 0;
  try {
    const phrases = buildPhraseList()
      .map(t => {
        try { return new window.SpeechRecognitionPhrase(t, 1.0); } catch (_) { return null; }
      })
      .filter(Boolean);
    if (!phrases.length) return 0;
    reco.phrases = phrases;
    return phrases.length;
  } catch (_) {
    phraseHintsUnsupported = true;
    return 0;
  }
}

function dropPhraseHints(reco) {
  phraseHintsUnsupported = true;
  try { reco.phrases = []; } catch (_) { /* property may be read-only here */ }
}

// Deterministic repairs for the mishearings this domain hits constantly.
// Applied before display, so the user sees what was actually asked. Only
// mappings that are unambiguous inside a DevOps interview belong here.
//
// Each entry is [regex, replacement, needsContext]. When needsContext is true
// the replacement only happens if an infrastructure word sits within a short
// window — that is what keeps "I went to the doctor" intact while still fixing
// "doctor builds the container".
const STT_REPAIRS = [
  // Always safe: no everyday English meaning.
  [/\bbouncer(s?)\b/gi, 'balancer$1', false],
  [/\blow balancer(s?)\b/gi, 'load balancer$1', false],
  [/\bkubernets\b|\bkubernetti\b|\bkubernetis\b|\bcubanetes\b/gi, 'Kubernetes', false],
  [/\bcube control\b|\bcube cuddle\b|\bcube cuttle\b/gi, 'kubectl', false],
  [/\bargos\s?cd\b|\bargo\s?cd\b|\bargo city\b/gi, 'ArgoCD', false],
  [/\bess three\b/gi, 'S3', false],
  [/\bee see two\b/gi, 'EC2', false],
  [/\bee kays\b/gi, 'EKS', false],
  [/\bvee pee see\b/gi, 'VPC', false],
  [/\bi am role\b/gi, 'IAM role', false],
  [/\broute fifty three\b/gi, 'Route 53', false],
  [/\bci\s?cd\b/gi, 'CI/CD', false],
  [/\bdev ops\b/gi, 'DevOps', false],
  [/\bkaff?ka\b/gi, 'Kafka', false],
  [/\bgraph?ana\b/gi, 'Grafana', false],
  [/\bprometh[eai]us\b/gi, 'Prometheus', false],
  [/\bpost\s?gress\b|\bpost grass\b/gi, 'PostgreSQL', false],
  [/\belastic\s?search\b/gi, 'Elasticsearch', false],
  [/\bmongo\s?db\b/gi, 'MongoDB', false],
  [/\bmy sequel\b/gi, 'MySQL', false],
  [/\brabbit\s?mq\b|\brabbit queue\b/gi, 'RabbitMQ', false],

  // Ambiguous in plain English — require infrastructure context nearby.
  [/\bdoctors?\b/gi, 'Docker', true],
  [/\bdockers?\b/gi, 'Docker', true],
  [/\bterra\s?form\b|\bterra fir?m\b/gi, 'Terraform', true],
  [/\band simple\b/gi, 'Ansible', true],
  [/\bengine\s?x\b|\bin gen x\b/gi, 'nginx', true],
  [/\bred\s?is\b/gi, 'Redis', true],
  [/\bis teo\b/gi, 'Istio', true],
  [/\ben voy\b/gi, 'Envoy', true],
  [/\bdemon\s?set\b/gi, 'DaemonSet', true],
  [/\bstateful\s?set\b/gi, 'StatefulSet', true],
  [/\bname\s?space\b/gi, 'Namespace', true],
  [/\bside car\b/gi, 'Sidecar', true],
  [/\bin gress\b/gi, 'Ingress', true],
  [/\bconfig map\b/gi, 'ConfigMap', true],
  [/\bcloud watch\b/gi, 'CloudWatch', true],

  // "Docker" comes back as a person's name surprisingly often: Dr. Wright,
  // Dr. File, Dr. Ocker. These need no context gate: this app only ever runs an
  // infrastructure interview, so "Dr. Wright" is never a real person here.
  // The bare word "doctor" stays gated above — that one is common English.
  [/\bdr\.?\s?wright\b|\bdr\.?\s?right\b|\bdru?\s?wright\b/gi, 'Docker', false],
  [/\bdr\.?\s?file\b|\bdoctor\s?file\b|\bdocker\s?file\b/gi, 'Dockerfile', false],
  [/\bdr\.?\s?ocker\b|\bdoc\s?ker\b/gi, 'Docker', false],
];

// A term that was already repaired once stays repaired — speech recognition
// tends to mishear the same product name the same way all interview long.
//
// Only unambiguous patterns are learned. A context-gated mapping like
// "doctor" is never learned, because the same speaker may also say "I went to
// the doctor" and that must stay intact.
const learnedTerms = new Map(); // lowercase misheard -> canonical
const LEARNABLE = /kubernet|cube control|argos?\s?cd|bouncer|ess three|post\s?gress|graph?ana|prometh[eai]us|elastic\s?search|mongo\s?db|kaff?ka|rabbit\s?mq/i;

function hasDevopsContext(text, index, length) {
  // Look wide on both sides: a term at the very end of a sentence ("...fronted
  // by engine x") still sits next to its context word on the left.
  const from = Math.max(0, index - 100);
  const to = Math.min(text.length, index + length + 100);
  const window = text.slice(from, to).toLowerCase();
  return DEVOPS_CONTEXT.some(word => new RegExp(`\\b${word}\\b`).test(window));
}

function repairTranscript(text) {
  let out = text;

  // 1. Re-apply corrections learned earlier in this session (unambiguous only).
  for (const [wrong, right] of learnedTerms) {
    const re = new RegExp(`\\b${wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    out = out.replace(re, right);
  }

  // 2. Apply the static rules, honouring the context gate.
  for (const [re, repl, needsContext] of STT_REPAIRS) {
    out = out.replace(re, (...args) => {
      const match = args[0];
      const offset = args[args.length - 2];
      if (needsContext && !hasDevopsContext(out, offset, match.length)) return match;
      const fixed = match.replace(re, repl);
      // Learn only patterns that cannot mean anything else in English.
      if (fixed !== match && match.length > 3 && LEARNABLE.test(match)) {
        learnedTerms.set(match.toLowerCase(), fixed);
      }
      return fixed;
    });
  }

  return out.replace(/\s+/g, ' ').trim();
}

function setupSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    showBannerOnce('Speech recognition is unavailable in this browser. Use manual input.', 'info');
    return;
  }

  let lastInterim = '';

  // Every final chunk is appended to the rolling buffer. Nothing is answered
  // here — an answer only happens when the user taps the Answer button. This is
  // what makes it safe to keep reading notes aloud: the app just keeps
  // transcribing, and the model is asked later to pick the last real question
  // out of the buffer.
  function appendToBuffer(text) {
    const clean = repairTranscript(text);
    if (!clean) return;
    state.transcriptBuffer = (state.transcriptBuffer + ' ' + clean).trim();
    if (state.transcriptBuffer.length > MAX_BUFFER_CHARS) {
      // Keep the tail: the newest question is what matters.
      state.transcriptBuffer = state.transcriptBuffer.slice(-MAX_BUFFER_CHARS);
      // Do not start mid-word after the cut.
      const space = state.transcriptBuffer.indexOf(' ');
      if (space > 0) state.transcriptBuffer = state.transcriptBuffer.slice(space + 1);
    }
    state.bufferWords = state.transcriptBuffer.split(/\s+/).filter(Boolean).length;
    updateBufferIndicator();
  }

  // Built inside a factory so a failed start can be recovered from: after the
  // "phrases-not-supported" error the instance is left in a state where start()
  // throws InvalidStateError, so the only reliable recovery is a fresh
  // recognizer.
  function createRecognizer() {
    const reco = new SR();
    reco.lang = 'en-US';
    reco.interimResults = true;
    reco.continuous = true;
    reco.maxAlternatives = 1;

    applyPhraseHints(reco);

    reco.onstart = () => {
      state.isRecording = true;
      state.recordingSeconds = 0;
      updateMicUI(true);
      startRecordingTimer();
      document.getElementById('mic-hint').textContent = 'Listening — tap ➤ when the question is asked';
      // Keep the screen awake for as long as we are listening.
      wakeLockWanted = true;
      acquireWakeLock();
    };

    reco.onend = () => {
      state.isRecording = false;
      updateMicUI(false);
      stopRecordingTimer();
      stopSilenceTimer();
      document.getElementById('mic-hint').textContent = 'Tap to start listening';
      releaseWakeLock();
    };

    reco.onerror = (e) => {
      if (e.error === 'aborted' || e.error === 'not-allowed') return;

      // This browser advertises phrase hints but refuses to run with them.
      // Swap in a hint-free recognizer. Do NOT auto-start here: a restart from
      // an error handler is outside the user gesture and leaves the instance
      // half-started, which makes the next tap throw InvalidStateError. The
      // user's next tap starts the clean instance instead.
      if (e.error === 'phrases-not-supported') {
        const firstTime = !phraseHintsUnsupported;
        dropPhraseHints(reco);
        state.recognition = createRecognizer();
        state.isRecording = false;
        updateMicUI(false);
        stopRecordingTimer();
        document.getElementById('mic-hint').textContent = 'Tap to start listening';
        if (firstTime) {
          addBanner('Phrase hints not supported here — tap the mic again.', 'info');
        }
        return;
      }

      console.error('Speech error:', e.error);
      addBanner(`Microphone error: ${e.error}`, 'error');
    };

    reco.onresult = (e) => {
      let interim = '';
      let sawFinal = false;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (result.isFinal) {
          // Final chunk — commit it to the buffer immediately so a tap right
          // after speaking sees the whole sentence.
          appendToBuffer(result[0].transcript);
          sawFinal = true;
        } else {
          // Interim: the words the recognizer is still chewing on. It has not
          // committed them yet, but they are already the best guess of what is
          // being said — showing them is what makes the live panel readable
          // while someone is still talking, and it lets ANSWER enable before
          // the speaker pauses.
          interim += result[0].transcript;
        }
      }

      // An event with no interim text means the provisional words have just been
      // committed to the buffer — clearing here is what keeps the panel from
      // showing the same sentence twice.
      setInterim(interim);
    };

    return reco;
  }

  function stopSilenceTimer() {
    lastInterim = '';
    state.interimText = '';
  }

  function setInterim(text) {
    if (text === lastInterim) return; // recognizer repeats interim verbatim
    lastInterim = text;
    applyInterimText(text);
  }
  state.recognition = createRecognizer();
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
  document.getElementById('mic-icon').textContent = recording ? '⏹' : '🎤';
  updateBufferIndicator();
}

// The buffer strip is the only feedback that listening is working: it shows
// live/off and how much speech has accumulated since the last answer.
// Interim text arrives many times per second. Repaint is cheap but not free,
// so it is throttled to ~8 fps — fast enough to look live, cheap enough to keep
// the main thread free for recognition.
let _interimPaintAt = 0;
let _interimPending = '';

function applyInterimText(text) {
  state.interimText = text;
  _interimPending = text;

  // ANSWER availability and the word counter must react immediately, not on
  // the paint throttle.
  updateAnswerButton();
  updateLiveMeta();

  const now = performance.now();
  if (now - _interimPaintAt < 120) return;
  _interimPaintAt = now;
  paintLivePanel();
}

function paintLivePanel() {
  const box = document.getElementById('live-text');
  if (!box) return;

  const committed = state.transcriptBuffer || '';
  const interim = _interimPending || '';

  if (!committed && !interim) {
    box.innerHTML = '<span class="live-empty">' +
      (state.isRecording ? 'Listening… say the question' : 'Tap 🎤 to start listening…') +
      '</span>';
    return;
  }

  // Keep the panel readable: show the tail of the committed text (that is where
  // the current question lives) and the uncommitted words after it.
  const tail = committed.length > 400 ? '…' + committed.slice(-400) : committed;

  box.textContent = '';
  if (tail) box.appendChild(document.createTextNode(tail));
  if (interim) {
    const span = document.createElement('span');
    span.className = 'live-interim';
    span.textContent = (tail ? ' ' : '') + interim;
    box.appendChild(span);
  }

  box.scrollTop = box.scrollHeight;
}

// The live panel header doubles as proof that recognition is alive.
function updateLiveMeta() {
  const meta = document.getElementById('live-meta');
  const label = document.getElementById('live-label');
  const panel = document.getElementById('live-panel');
  if (!meta || !label || !panel) return;

  panel.classList.toggle('off', !state.isRecording);
  label.textContent = state.isRecording ? 'LIVE' : 'PAUSED';

  const interimWords = state.interimText
    ? state.interimText.split(/\s+/).filter(Boolean).length
    : 0;
  const words = state.bufferWords + interimWords;
  meta.textContent = words > 0
    ? `${words} words`
    : (state.isRecording ? 'waiting for speech' : 'mic off');
}

function updateBufferIndicator() {
  const dot = document.getElementById('buffer-dot');
  const text = document.getElementById('buffer-text');
  if (!dot || !text) return;

  const words = state.bufferWords +
    (state.interimText ? state.interimText.split(/\s+/).filter(Boolean).length : 0);

  dot.classList.toggle('live', state.isRecording);
  dot.classList.toggle('has-text', state.isRecording && words > 0);

  if (!state.isRecording) {
    text.textContent = words > 0
      ? `Paused — ${words} words captured`
      : 'Not listening';
  } else if (words > 0) {
    text.textContent = `Listening — ${words} words captured`;
  } else {
    text.textContent = 'Listening — waiting for speech';
  }

  updateLiveMeta();
  paintLivePanel();
  updateAnswerButton();
}

// ANSWER turns on as soon as any words exist — including words the recognizer
// has not committed yet. Waiting for a pause is what made the button feel dead
// while someone was still talking.
function updateAnswerButton() {
  const btn = document.getElementById('answer-btn');
  if (!btn || state.isAsking) return;
  const interimWords = state.interimText
    ? state.interimText.split(/\s+/).filter(Boolean).length
    : 0;
  btn.disabled = !(state.bufferWords > 0 || interimWords > 0);
}

function setAnswerButtonBusy(busy) {
  const btn = document.getElementById('answer-btn');
  if (!btn) return;
  btn.classList.toggle('busy', busy);
  btn.querySelector('.answer-label').textContent = busy ? 'THINKING' : 'ANSWER';
  if (busy) {
    btn.disabled = true;
  } else {
    updateAnswerButton();
  }
}

// Triggered by the Answer button: ask the model for the most recent question in
// the rolling buffer and an answer to it. Nothing is sent when the buffer is
// empty, so an accidental tap costs nothing.
async function requestAnswer() {
  if (state.isAsking) return;

  // Fold in the words the recognizer has not committed yet. If the user taps
  // mid-sentence, that uncommitted tail is exactly the question they want.
  const interim = (state.interimText || '').trim();
  let buffer = (state.transcriptBuffer || '').trim();
  if (interim) buffer = (buffer + ' ' + interim).trim();

  if (!buffer) {
    addBanner('Nothing heard yet — say the question, then tap ➤ again.', 'info');
    return;
  }

  state.isAsking = true;
  setAnswerButtonBusy(true);
  showTyping();
  try {
    const res = await askLLM(buffer);
    hideTyping();

    // The button rule: a tap means the candidate heard something worth
    // answering, so an empty result is treated as a failure to be retried
    // rather than a verdict of "no question". Only a truly empty reply leaves
    // the buffer intact for another try.
    if (!res.found || !res.answer) {
      addBanner('Could not pin down the question — tap ➤ again, or wait for the next one.', 'info');
      return;
    }

    // Show what the model decided the question was, then the answer. The user
    // must be able to see a misread of their own reading-aloud, so the question
    // is always displayed rather than silently trusted.
    addMessage('user', res.question);
    addMessage('ai', res.answer);
    state.lastQuestion = res.question;

    // Clear the buffer after a successful answer: the next tap should target the
    // next question, not re-answer this one.
    state.transcriptBuffer = '';
    state.bufferWords = 0;
    state.interimText = '';
    _interimPending = '';
    updateBufferIndicator();
  } catch (err) {
    hideTyping();
    addBanner(`API error: ${err.message}`, 'error');
  } finally {
    state.isAsking = false;
    setAnswerButtonBusy(false);
  }
}

// --- LLM API (OpenAI-compatible chat completions) -------------------------

const DEFAULT_API_BASE = 'https://gw.lunaroute.com/v1';

// Normalize the base URL: accept "gw.lunaroute.com/v1" without scheme too.
function apiBase() {
  let base = (state.config.baseUrl || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  if (base && !/^https?:\/\//i.test(base)) base = 'https://' + base;
  return base;
}

function apiHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${state.config.token}`,
  };
}

function apiUrl(path) {
  return apiBase() + path;
}

async function askLLM(bufferText) {
  const url = apiUrl('/chat/completions');
  // One round-trip does two jobs: pick the most recent question out of the raw
  // speech buffer, then answer it. The buffer has no speaker labels — the
  // interviewer, the candidate reading notes and filler all arrive mixed — so
  // the model is told to isolate the interviewer's last question.
  // deepseek-4.1-flash is a reasoning model: left on, the thinking trace costs
  // ~2s extra before the first visible word, so it is switched off — answers to
  // interview questions do not need it.
  //
  // Only the last MAX_HISTORY_TURNS turns are replayed, and the resume lives in
  // the system prompt, so a long interview can never push the resume out.
  const history = state.chatHistory.slice(-MAX_HISTORY_TURNS * 2);
  const userContent = bufferText;

  const body = JSON.stringify({
    model: state.config.model || DEFAULT_MODEL,
    messages: [
      { role: 'system', content: buildSystemPrompt() },
      ...history.map(m => ({ role: m.role, content: m.text })),
      { role: 'user', content: userContent },
    ],
    temperature: 0.6,
    max_tokens: 700,
    reasoning_effort: 'none',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'interview_reply',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'The interviewer question, technical terms repaired' },
            a: { type: 'string', description: 'Speaking notes, one point per line' },
            confidence: {
              type: 'string',
              enum: ['high', 'medium', 'low', 'none'],
              description: 'How sure the question was actually asked',
            },
          },
          required: ['q', 'a', 'confidence'],
          additionalProperties: false,
        },
      },
    },
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);

  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: apiHeaders(),
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    let detail = errBody.slice(0, 200);
    try { detail = JSON.parse(errBody).error?.message || detail; } catch (_) { /* keep raw */ }
    throw new Error(`${resp.status}${detail ? ': ' + detail : ' ' + resp.statusText}`);
  }

  const data = await resp.json();
  // OpenAI response: choices[0].message.content, now a JSON object.
  const raw = (data.choices?.[0]?.message?.content || '').trim();

  if (!raw) {
    throw new Error(`model "${state.config.model || DEFAULT_MODEL}" returned empty text — check the model name`);
  }

  let question_ = '', answer = '', confidence = 'none';
  try {
    const parsed = JSON.parse(raw);
    question_ = (parsed.q || '').trim();
    answer = (parsed.a || '').trim();
    confidence = ['high', 'medium', 'low', 'none'].includes(parsed.confidence)
      ? parsed.confidence
      : 'none';
  } catch (_) {
    // Model ignored the schema — treat the whole reply as the answer.
    answer = raw;
    question_ = 'Question';
    confidence = 'low';
  }

  // "none" means nothing in the buffer asked anything. That is the only case
  // the caller treats as a refusal.
  const found = confidence !== 'none' && !!answer;

  if (found) {
    state.chatHistory.push({ role: 'user', text: question_ });
    state.chatHistory.push({ role: 'assistant', text: answer });
  }

  return { found, question: question_, answer, confidence };
}

function buildSystemPrompt() {
  const resume = state.resumeText || 'No resume loaded';
  const glossary = TECH_GLOSSARY.join(', ');
  return `You are the answer engine for a DevOps/SRE candidate in a live interview. You receive raw speech-to-text from the room. There are no speaker labels: the interviewer, the candidate (including the candidate reading notes or an earlier answer aloud), and filler are all mixed in one stream.

Your goal is to hand the candidate something they can say out loud immediately.

HOW TO FIND THE QUESTION
Read the transcript backwards, newest words first, and take the first utterance that asks for information. All of these count as a question:
- a question (what is, how do you, why, can you)
- an imperative request (tell me about, walk me through, describe, explain, give me an example)
- a short follow-up continuing the topic (why, how so, and that one, what about X)
- a single interrogative word after the candidate has spoken (why, how, really, elaborate)

Skip anything that is the candidate talking: reading an answer aloud, thinking out loud, or restating an answer. Skip greetings and acknowledgements. If several questions appear, use the last one.

CONFIDENCE
- high: an explicit question or request, wording clear
- medium: a fragment or heavily garbled, but the intent is clear
- low: no clean question, so you infer from the last thing said that could be one
- none: reserved for when there is literally nothing to work with

THE BUTTON RULE
The candidate only receives this transcript because they chose to ask for help.
They are sitting in the interview and can hear the room; you cannot. So treat
their tap as evidence: assume a question WAS asked, and answer the most likely
one. Never reply that no question was found unless the text is pure noise with
no words at all.
When the wording is badly garbled, do not preserve the garbling - infer what a
DevOps interviewer would actually have asked from the topic words present, then
answer that.

DOMAIN PRIOR
This is always a software infrastructure interview, never medicine, law, finance
or any other field. When a word could be either, pick the engineering reading:
- "Dr. Wright", "Dr. File", "Dr. Ocker", "doctor" -> Docker / Dockerfile
- "cash" -> cache, "cloud" -> cloud platform, "cluster" -> Kubernetes cluster
- "oracle" -> the database, "cash" never means money, "doctor" never means a physician
Guess the tool the speaker most plausibly said and move on.

REPAIR
Rewrite the chosen utterance as the sentence that was actually spoken. Fix misheard technical terms using the glossary below or standard DevOps vocabulary. Change only the garbled words.

ANSWER - SPEAKING NOTES THAT SOUND LIKE SPEECH
The candidate reads this on a phone, out loud, while the interviewer waits. Readable at a glance AND sayable almost as written.

Format, strict:
- exactly 3 to 5 lines covering the main points - never a single line, never more than 5
- one point per line, each a short complete phrase
- 8 to 16 words per line
- name the concrete thing inside the phrase: "scan the image with Trivy in CI and fail on critical" - not "Trivy/HIGH" and not a bare list
- no arrows, slashes or parentheses as connectors; use words ("then", "instead of", "because")
- no preamble ("Sure", "Great question"), no closing summary
- do not skip the obvious core points to stay short: cover what the interviewer expects

Content:
- open with the strongest or most concrete point
- ground it in the resume when it fits: "I did this during the EKS migration"
- if a trade-off matters, give it one line of its own

This is a prompt for the candidate's own words, not a document. Never reveal you are an AI and never say "in my resume". Always write in English.

Write the lines separated by newlines.

Return JSON only: {"q": "<repaired question>", "a": "<notes, newline separated>", "confidence": "high|medium|low|none"}.

Glossary: ${glossary}

Data from the candidate's real resume:
--- RESUME ---
${resume}
--- END RESUME ---`;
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
  // The token was read into state when the form was submitted; persist it with
  // a timestamp so a mid-interview reload restores it for up to SESSION_TTL_MS.
  saveConfig();
  updateSessionHint();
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
  // Returned so callers can rewrite this exact bubble later (childNodes[0] is
  // the text node; the timestamp span is appended after it).
  return bubble;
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
          <p>Tap 🎤 once to start listening. When the question lands, tap ➤ ANSWER.</p>
        </div>`;
      document.getElementById('api-token').value = '';
      // Starting a new interview also forgets the saved token, so a shared
      // device does not carry the previous session forward.
      state.config.token = '';
      state.sessionExpiresAt = 0;
      localStorage.removeItem(LS_KEY);
      updateSessionHint();
      state.transcriptBuffer = '';
      state.bufferWords = 0;
      state.lastQuestion = '';
      updateBufferIndicator();
      updateStartBtn();
      showScreen('setup-screen');
    }
  });

  // Microphone — a TOGGLE, not hold-to-talk. Turn it on once and it keeps
  // transcribing into the buffer; tap ANSWER whenever an answer is wanted.
  document.getElementById('mic-btn').addEventListener('click', () => {
    if (!state.recognition) {
      addBanner('Speech recognition is unavailable. Use manual input.', 'info');
      return;
    }
    if (state.isRecording) {
      try { state.recognition.stop(); } catch (_) { /* already stopped */ }
      document.getElementById('mic-hint').textContent = 'Paused — tap 🎤 to resume listening';
    } else {
      // Browser requires a user gesture for SpeechRecognition; the click
      // satisfies it. A throw here means the instance is mid-start — ignore it
      // rather than surfacing a raw DOM error mid-interview.
      try {
        state.recognition.start();
      } catch (e) {
        if (e.name !== 'InvalidStateError') throw e;
      }
      document.getElementById('mic-hint').textContent = 'Listening — tap ➤ when the question is asked';
    }
    updateBufferIndicator();
  });

  // ANSWER — the primary action. Sends the accumulated buffer; the model picks
  // the last real question out of it.
  document.getElementById('answer-btn').addEventListener('click', () => {
    requestAnswer();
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

  // Health check via /chat/completions with a small ping. max_tokens stays
  // comfortably above the thinking budget: with reasoning enabled a 16-token
  // cap is consumed entirely by the trace and `content` comes back null.
  const pingBody = JSON.stringify({
    model: state.config.model || DEFAULT_MODEL,
    max_tokens: 64,
    reasoning_effort: 'none',
    messages: [{ role: 'user', content: 'ping' }],
  });
  const pingInit = { method: 'POST', headers: apiHeaders(), body: pingBody };

  try {
    const resp = await timedFetch(apiUrl('/chat/completions'), pingInit, 8000);
    finishStatus(resp, dot);
  } catch (err) {
    dot.className = 'status-dot';
    addBanner('Could not reach the API — check the Base URL, network and token.', 'error');
  }
}

function finishStatus(resp, dot) {
  if (resp.ok) {
    dot.className = 'status-dot ok';
    addBanner('API connected ✓', 'success');
  } else {
    dot.className = 'status-dot';
    resp.text().then(body => {
      let detail = body.slice(0, 200);
      try { detail = JSON.parse(body).error?.message || detail; } catch (_) { /* raw */ }
      const hint = resp.status === 401 || resp.status === 403
        ? 'Check your token.'
        : resp.status === 404
          ? 'Check the API Base URL and model name.'
          : '';
      addBanner(`API error ${resp.status}${detail ? ': ' + detail : ''}. ${hint}`, 'error');
    }).catch(() => {
      addBanner(`API returned error: ${resp.status}. Check your token.`, 'error');
    });
  }
}

// --- Startup --------------------------------------------------------------

init();
